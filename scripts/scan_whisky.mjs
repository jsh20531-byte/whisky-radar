/**
 * GS25 위스키 재고 초정밀 2.0km 격자 스캔 스크립트 (포화 격자 자동 4분할 반영)
 * 실행: node scripts/scan_whisky.mjs
 */
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_API_URL =
  process.env.GS25_INVENTORY_API_URL ||
  "https://mcp.gs25.example.com/api/inventory/check";

const STORE_LIMIT = 20;
const GRID_SPACING_KM = 2.0;
const STEP_LAT_2KM = 0.018;
const STEP_LNG_2KM = 0.0226;
const MAX_SPLIT_DEPTH = 2;
const CONCURRENCY = 6;
const REQUEST_TIMEOUT_MS = 12000;

const WHISKY_TARGETS = [
  { code: "MACALLAN_110_PROOF", name: "맥캘란 셰리 오크 110 프루프", keywords: ["맥캘란 110", "110 프루프"] },
];

const COVERAGE_BOXES = [
  {
    region: "서울",
    zone: "서울전역",
    minLat: 37.445,
    maxLat: 37.701,
    minLng: 126.795,
    maxLng: 127.182
  },
  {
    region: "김포",
    zone: "김포전역",
    minLat: 37.555,
    maxLat: 37.735,
    minLng: 126.525,
    maxLng: 126.805
  },
  {
    region: "일산",
    zone: "일산전역",
    minLat: 37.605,
    maxLat: 37.715,
    minLng: 126.715,
    maxLng: 126.915
  },
  {
    region: "파주",
    zone: "파주전역",
    minLat: 37.705,
    maxLat: 37.865,
    minLng: 126.685,
    maxLng: 126.925
  },
  {
    region: "인천",
    zone: "인천전역",
    minLat: 37.345,
    maxLat: 37.595,
    minLng: 126.575,
    maxLng: 126.785
  }
];

function build2KmSeedCells() {
  const cells = [];
  const seen = new Set();

  for (const box of COVERAGE_BOXES) {
    let rowIdx = 0;
    for (let lat = box.minLat; lat <= box.maxLat + 1e-9; lat += STEP_LAT_2KM) {
      rowIdx += 1;
      let colIdx = 0;
      for (let lng = box.minLng; lng <= box.maxLng + 1e-9; lng += STEP_LNG_2KM) {
        colIdx += 1;
        const rLat = Number(lat.toFixed(6));
        const rLng = Number(lng.toFixed(6));
        const dedupKey = `${rLat.toFixed(4)}_${rLng.toFixed(4)}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);

        cells.push({
          region: box.region,
          zone: box.zone,
          label: `${box.region}-2km-R${rowIdx}C${colIdx}`,
          lat: rLat,
          lng: rLng,
          dLat: STEP_LAT_2KM,
          dLng: STEP_LNG_2KM,
          depth: 0
        });
      }
    }
  }

  return cells;
}

function parseQty(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  if (typeof raw === "boolean") return raw ? 1 : 0;
  if (typeof raw === "string") {
    const matched = raw.match(/\d+/);
    return matched ? parseInt(matched[0], 10) : 0;
  }
  if (raw && typeof raw === "object") {
    return parseQty(raw.qty ?? raw.quantity ?? raw.stock ?? raw.count ?? raw.ea ?? 0);
  }
  return 0;
}

function splitCellIntoFour(cell) {
  const halfLat = cell.dLat / 2;
  const halfLng = cell.dLng / 2;
  const offsets = [
    { suffix: "NW", dLatSign: +1, dLngSign: -1 },
    { suffix: "NE", dLatSign: +1, dLngSign: +1 },
    { suffix: "SW", dLatSign: -1, dLngSign: -1 },
    { suffix: "SE", dLatSign: -1, dLngSign: +1 }
  ];

  return offsets.map((o) => ({
    region: cell.region,
    zone: cell.zone,
    label: `${cell.label}·${o.suffix}`,
    lat: Number((cell.lat + o.dLatSign * (halfLat / 2)).toFixed(6)),
    lng: Number((cell.lng + o.dLngSign * (halfLng / 2)).toFixed(6)),
    dLat: halfLat,
    dLng: halfLng,
    depth: (cell.depth || 0) + 1
  }));
}

async function fetchInventoryAtPoint(cell, whisky) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(DEFAULT_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        lat: cell.lat,
        lng: cell.lng,
        radiusKm: GRID_SPACING_KM / 2,
        storeLimit: STORE_LIMIT,
        whiskyCode: whisky.code,
        whiskyName: whisky.name,
        keywords: whisky.keywords,
        regionHint: `${cell.region} ${cell.label}`
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      return { stores: [], saturated: false, error: `HTTP ${res.status}` };
    }

    const data = await res.json();
    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(data?.stores)
      ? data.stores
      : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.branches)
      ? data.branches
      : Array.isArray(data?.data?.stores)
      ? data.data.stores
      : [];

    const saturated = rawList.length >= STORE_LIMIT;

    const stores = rawList
      .map((item) => {
        const qty = parseQty(
          item?.qty ?? item?.quantity ?? item?.stock ?? item?.stockQty ?? item?.count ?? item?.inStock
        );
        const storeName = String(
          item?.storeName ?? item?.storeNm ?? item?.branchName ?? item?.name ?? ""
        ).trim();
        const address = String(
          item?.address ?? item?.roadAddr ?? item?.lotAddr ?? item?.addr ?? ""
        ).trim();
        const lat = Number(item?.lat ?? item?.y ?? cell.lat);
        const lng = Number(item?.lng ?? item?.x ?? cell.lng);
        const storeId = String(
          item?.storeId ?? item?.storeCd ?? item?.id ?? `${storeName}__${address}`
        ).trim();

        return {
          storeId,
          storeName,
          address,
          region: item?.region || cell.region,
          zone: item?.zone || cell.zone,
          lat: Number.isFinite(lat) ? lat : cell.lat,
          lng: Number.isFinite(lng) ? lng : cell.lng,
          qty
        };
      })
      .filter((s) => s.storeName && s.qty > 0);

    return { stores, saturated, error: null };
  } catch (err) {
    return {
      stores: [],
      saturated: false,
      error: err?.name === "AbortError" ? "TIMEOUT" : String(err?.message || err)
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runPool(tasks, concurrency = CONCURRENCY) {
  const results = [];
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      const idx = cursor++;
      results[idx] = await tasks[idx]();
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function main() {
  const startedAt = new Date();
  const seedCells = build2KmSeedCells();
  const storeMap = new Map();
  let saturatedSplits = 0;
  let scannedTasks = 0;
  let errorCount = 0;

  console.log(
    `[INIT] 초정밀 ${GRID_SPACING_KM}km 격자 ${seedCells.length}개 생성 완료 (위스키 ${WHISKY_TARGETS.length}종, 포화 시 최대 ${MAX_SPLIT_DEPTH}차 4분할)`
  );

  const queue = seedCells.map((c) => ({ ...c, depth: 0 }));
  const visitedKeys = new Set();

  while (queue.length > 0) {
    const batch = queue.splice(0, queue.length);
    const tasks = [];

    for (const cell of batch) {
      const cellKey = `${cell.lat.toFixed(5)}_${cell.lng.toFixed(5)}_d${cell.depth}`;
      if (visitedKeys.has(cellKey)) continue;
      visitedKeys.add(cellKey);

      for (const whisky of WHISKY_TARGETS) {
        tasks.push(async () => {
          scannedTasks += 1;
          const res = await fetchInventoryAtPoint(cell, whisky);

          if (res.error) {
            errorCount += 1;
          }

          if (res.saturated && cell.depth < MAX_SPLIT_DEPTH) {
            saturatedSplits += 1;
            const children = splitCellIntoFour(cell);
            queue.push(...children);
          }

          for (const st of res.stores) {
            let entry = storeMap.get(st.storeId);
            if (!entry) {
              entry = {
                id: st.storeId,
                name: st.storeName,
                address: st.address,
                region: st.region,
                zone: st.zone,
                lat: st.lat,
                lng: st.lng,
                whiskies: {}
              };
              storeMap.set(st.storeId, entry);
            }

            const prevQty = entry.whiskies[whisky.name] || 0;
            entry.whiskies[whisky.name] = Math.max(prevQty, st.qty);
          }
        });
      }
    }

    await runPool(tasks, CONCURRENCY);
    console.log(
      `[GRID-2KM] 누적 조회 ${scannedTasks}건 | 포화 4분할 ${saturatedSplits}회 | 분할 대기 ${queue.length}개 | 탐지 매장 ${storeMap.size}곳`
    );
  }

  const stores = Array.from(storeMap.values())
    .map((s) => {
      const totalQty = Object.values(s.whiskies).reduce((acc, n) => acc + n, 0);
      const whiskyList = Object.entries(s.whiskies).map(([name, qty]) => ({ name, qty }));
      return {
        ...s,
        totalQty,
        whiskyList
      };
    })
    .filter((s) => s.totalQty > 0)
    .sort((a, b) => b.totalQty - a.totalQty);

  const totalBottles = stores.reduce((sum, s) => sum + s.totalQty, 0);
  const finishedAt = new Date();

  const snapshot = {
    generatedAt: finishedAt.toISOString(),
    startedAt: startedAt.toISOString(),
    scanMode: "ULTRA_2KM_SATURATED_4SPLIT",
    gridSpacingKm: GRID_SPACING_KM,
    storeLimit: STORE_LIMIT,
    maxSplitDepth: MAX_SPLIT_DEPTH,
    stats: {
      seedCellCount: seedCells.length,
      scannedTasks,
      saturatedSplits,
      errorCount,
      storeCount: stores.length,
      totalBottles
    },
    stores
  };

  const outPath = path.resolve(process.cwd(), "snapshot.json");
  await fs.writeFile(outPath, JSON.stringify(snapshot, null, 2), "utf8");
  console.log(
    `[DONE] snapshot.json 저장 완료 (초기 2.0km 격자 ${seedCells.length}개, 포화 4분할 ${saturatedSplits}회, 매장 ${stores.length}곳, 총 ${totalBottles}병)`
  );
}

main().catch((err) => {
  console.error("[FATAL]", err);
  process.exit(1);
});

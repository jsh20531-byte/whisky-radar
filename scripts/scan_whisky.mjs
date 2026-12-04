/**
 * GS25 위스키 재고 그리드 스캐너 (GitHub Actions 1시간 주기 실행용)
 * - 타겟 위스키 목록을 기본값으로 스캔하고 snapshot.json을 생성합니다.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_TARGETS = [
  '맥캘란 셰리 오크 110 프루프',
];

const API_ENDPOINT =
  process.env.GS25_SCAN_ENDPOINT ||
  'https://ourspace-api.gsretail.com/search/v1/search/store/inventory';

const GRID_POINTS = [
  // 서울 주요 거점
  { name: '강남·서초', lat: 37.4979, lng: 127.0276 },
  { name: '잠실·송파', lat: 37.5133, lng: 127.1001 },
  { name: '여의도·영등포', lat: 37.5219, lng: 126.9245 },
  { name: '홍대·마포', lat: 37.5563, lng: 126.9236 },
  { name: '종로·명동', lat: 37.5704, lng: 126.9922 },
  { name: '건대·성수', lat: 37.5407, lng: 127.0702 },
  // 경기·인천 서북부/수도권 주요 권역
  { name: '김포·고촌', lat: 37.6152, lng: 126.7156 },
  { name: '일산·고양', lat: 37.6584, lng: 126.832 },
  { name: '파주·운정', lat: 37.7599, lng: 126.78 },
  { name: '인천·부평', lat: 37.4895, lng: 126.7227 },
  { name: '부천·광명', lat: 37.5034, lng: 126.766 },
  { name: '분당·판교', lat: 37.3825, lng: 127.1189 },
  { name: '수원·용인', lat: 37.2636, lng: 127.0286 },
];

function parseTargets() {
  const envRaw = (process.env.TARGET_WHISKIES || '').trim();
  if (!envRaw) return DEFAULT_TARGETS;
  const parsed = envRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : DEFAULT_TARGETS;
}

async function fetchInventoryForPoint(query, point) {
  const url = new URL(API_ENDPOINT);
  url.searchParams.set('query', query);
  url.searchParams.set('lat', String(point.lat));
  url.searchParams.set('lng', String(point.lng));
  url.searchParams.set('limit', '20');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/plain, */*',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.stores)
        ? data.stores
        : Array.isArray(data?.items)
          ? data.items
          : [];

    return list
      .map((item) => {
        const storeName =
          item.storeName || item.branchName || item.name || item.strNm || '';
        const stock = Number(
          item.stock ?? item.qty ?? item.quantity ?? item.invCnt ?? 0
        );
        const lat = Number(item.lat ?? item.latitude ?? point.lat);
        const lng = Number(item.lng ?? item.longitude ?? point.lng);
        const address = item.address || item.addr || item.roadAddr || '';
        if (!storeName || Number.isNaN(lat) || Number.isNaN(lng)) return null;
        return {
          id: `${query}__${storeName}__${lat.toFixed(5)}_${lng.toFixed(5)}`,
          whisky: query,
          storeName,
          stock: Number.isFinite(stock) ? stock : 0,
          lat,
          lng,
          address,
          region: point.name,
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function run() {

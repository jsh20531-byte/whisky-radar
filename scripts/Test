/**
 * GS25 공식 API 직접 호출 테스트 (mcp.aka.page 미경유)
 * 실행: node scripts/test_gs25_direct.mjs
 */

const SEARCH_URL = "https://b2c-apigw.woodongs.com/search/v3/totalSearch";
const STOCK_URL = "https://b2c-bff.woodongs.com/api/bff/v2/store/stock";

// 테스트용: 조니워커 그린 (바코드 5000267134710), 강남역 좌표
const TEST_KEYWORD = "조니워커그린";
const TEST_ITEM_CODE = "5000267134710";
const TEST_LAT = 37.4979;
const TEST_LNG = 127.0276;

async function testSearch() {
  console.log("=== [1] 상품 검색 API (totalSearch) 테스트 ===");
  const res = await fetch(SEARCH_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0"
    },
    body: JSON.stringify({ query: TEST_KEYWORD })
  });
  const text = await res.text();
  console.log(`HTTP Status: ${res.status}`);
  console.log("Response (앞 500자):", text.slice(0, 500));
}

async function testStock() {
  console.log("\n=== [2] 매장 재고 API (store/stock) 테스트 ===");
  const params = new URLSearchParams({
    serviceCode: "01",
    itemCode: TEST_ITEM_CODE,
    XCoordination: String(TEST_LNG),
    YCoordination: String(TEST_LAT),
    pageNumber: "0",
    pageCount: "20",
    realTimeStockYn: "Y"
  });

  const res = await fetch(`${STOCK_URL}?${params.toString()}`, {
    method: "GET",
    headers: {
      "Accept": "application/json",
      "User-Agent": "Mozilla/5.0"
    }
  });
  const text = await res.text();
  console.log(`HTTP Status: ${res.status}`);
  console.log("Response (앞 500자):", text.slice(0, 500));
}

async function main() {
  try {
    await testSearch();
  } catch (err) {
    console.error("[1] 검색 오류:", err.message);
  }
  try {
    await testStock();
  } catch (err) {
    console.error("[2] 재고 오류:", err.message);
  }
}

main();

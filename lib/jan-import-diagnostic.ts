import { janCodeFromDetails, storedJanCode } from "./jan-code";

type JanProduct = { details: Record<string, string>; janLookupCompleted?: boolean };

export function importJanDiagnostic(input: {
  existing?: { janCode?: string | null; detailsJson?: string | null } | null;
  saleProduct: JanProduct;
  fetched: JanProduct;
  lookupState?: unknown;
  httpStatus?: unknown;
  buyHtmlReceived: boolean;
}): { state: string; code: string | null; message: string } {
  const known = storedJanCode(input.existing ?? {});
  const code = janCodeFromDetails(input.fetched.details) ?? known;
  if (code) {
    const stored = code === known;
    const source = stored ? "取得済み" : janCodeFromDetails(input.saleProduct.details) === code ? "販売ページ" : "買取ページ";
    return { state: stored ? "stored" : "acquired", code, message: `JAN: ${code}（${source}）` };
  }
  if (input.fetched.janLookupCompleted) {
    return { state: "not_listed", code: null, message: "JAN未取得：買取詳細に有効なJANの記載なし" };
  }
  const reasons: Record<string, string> = {
    not_needed: "再確認時期前",
    paused: "アクセス制限のため補助取得を休止中",
    blocked: "買取ページでアクセス確認・制限を検出",
    http_error: "買取ページのHTTPエラー",
    redirected: "買取ページから別のURLへ移動",
    wrong_page: "商品タブまたは管理番号が一致しない",
    network_error: "買取ページの通信・読込失敗",
    too_large: "買取ページのHTMLが大きすぎる",
    sale_present: "販売ページの表示と保存用HTMLのJAN判定が一致しない",
    cancelled: "補助取得を停止",
    unavailable: "JAN補助取得の応答なし",
  };
  const state = typeof input.lookupState === "string" ? input.lookupState : "";
  const reason = input.buyHtmlReceived ? "買取詳細の管理番号またはページ内容を確認できない"
    : Object.hasOwn(reasons, state) ? reasons[state] : "買取詳細を受信していない";
  const httpStatus = (state === "blocked" || state === "http_error") &&
    typeof input.httpStatus === "number" && Number.isInteger(input.httpStatus) &&
    input.httpStatus >= 100 && input.httpStatus <= 599 ? `（HTTP ${input.httpStatus}）` : "";
  return { state: state === "not_needed" ? "not_needed" : "unconfirmed", code: null, message: `JAN未取得：${reason}${httpStatus}` };
}

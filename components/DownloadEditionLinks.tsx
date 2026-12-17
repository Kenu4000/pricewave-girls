import type { DownloadEdition } from "@/lib/download-editions.mjs";

export function DownloadEditionLinks({edition}:{edition:DownloadEdition|null}) {
  const message= !edition ? "未取得" : edition.status==="listed" ? "販売リンク登録あり（現在の販売状況は未確認）" : edition.status==="not_listed" ? "対象DL販売リンクの登録なし（DL版が存在しないとは限りません）" : edition.status==="ambiguous" ? "作品の対応付け要確認" : "批評空間で作品を特定できませんでした";
  return (
    <section className="card detail-section">
      <h2>DL版の販売ページ</h2>
      <p className="muted">{message}</p>
      {edition?.links.length ? <div className="price-row">{edition.links.map(link=><a key={link.url} className="button secondary" href={link.url} target="_blank" rel="noopener noreferrer">{link.store}で開く</a>)}</div> : null}
      {edition?.sourceId ? <p className="muted"><a href={`https://erogamescape.org/~ap2/ero/toukei_kaiseki/game.php?game=${edition.sourceId}`} target="_blank" rel="noopener noreferrer">出典：ErogameScape</a> · {edition.checkedAt.slice(0,10)}</p> : null}
    </section>
  );
}

import type { DownloadEdition } from "@/lib/download-editions.mjs";

export function DownloadEditionLinks({edition}:{edition:DownloadEdition|null}) {
  if (!edition || (edition.status !== "listed" && edition.status !== "not_listed")) return null;
  const sourceId = edition.sourceId;
  const sourceUrl = typeof sourceId === "number" && Number.isSafeInteger(sourceId) && sourceId > 0
    ? `https://erogamescape.org/~ap2/ero/toukei_kaiseki/game.php?game=${sourceId}`
    : null;
  return (
    <>
      {sourceUrl && (
        <a className="button secondary" href={sourceUrl} target="_blank" rel="noopener noreferrer">批評空間で開く</a>
      )}
      {edition.status === "listed" && edition.links.map(link => (
        <a key={link.url} className="button secondary" href={link.url} target="_blank" rel="noopener noreferrer" title="批評空間の登録情報（現在の販売状況は未確認）">{link.store}で開く</a>
      ))}
    </>
  );
}

import type { DownloadEdition } from "@/lib/download-editions.mjs";

export function DownloadEditionLinks({edition}:{edition:DownloadEdition|null}) {
  if (edition?.status !== "listed" || !edition.links.length) return null;
  return (
    <>
      {edition.links.map(link => (
        <a key={link.url} className="button secondary" href={link.url} target="_blank" rel="noopener noreferrer" title="批評空間の登録情報（現在の販売状況は未確認）">{link.store}で開く</a>
      ))}
    </>
  );
}

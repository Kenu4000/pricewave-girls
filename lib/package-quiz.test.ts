import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";

const html = readFileSync(new URL("../viewer/quiz.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
if (!script) throw new Error("Missing quiz script");
const quiz = new Function(script + "\nreturn { eligible, uniquePool, isCorrect, hintFor, mosaicSize };")();
const product = (id: number, crawlIntervalDays: number | null, title = "作品" + id, imageUrl = "https://example.com/" + id + ".jpg") => ({ id, crawlIntervalDays, title, imageUrl });

test("quiz difficulty includes only the specified cumulative crawl periods", () => {
  const rows = [1, 2, 3, 7, 14, 30, null, 0, 4].map((days, i) => product(i + 1, days));
  for (const [mode, expected] of [["easy", [1, 2, 3]], ["normal", [1, 2, 3, 7]], ["hard", [1, 2, 3, 7, 14]]]) {
    assert.deepEqual(quiz.eligible(rows, mode).map((p: ReturnType<typeof product>) => p.crawlIntervalDays), expected);
  }
  assert.equal(quiz.eligible([product(1, 1, "作品", "")], "easy").length, 0);
});
test("quiz deduplicates equivalent titles and identical images", () => {
  assert.equal(quiz.uniquePool([product(1, 1, "同じ作品 初回版"), product(2, 3, "同じ作品 通常版")], "easy").length, 1);
  assert.equal(quiz.uniquePool([product(1, 1), product(2, 1, "別作品", "https://example.com/1.jpg")], "easy").length, 1);
});
test("quiz accepts normalized exact titles, not partial matches", () => {
  assert.equal(quiz.isCorrect("Ｋａｎｏｎ", {title: "Windowsソフト Kanon 初回版"}), true);
  assert.equal(quiz.isCorrect("ひらがな", {title: "ヒラガナ"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品2"}), false);
  assert.equal(quiz.isCorrect("", {title: "作品2"}), false);
});
test("quiz keeps mosaic width 64 and preserves aspect ratio", () => {
  assert.deepEqual(quiz.mosaicSize(100, 200), {width: 64, height: 128});
  assert.deepEqual(quiz.mosaicSize(200, 100), {width: 64, height: 32});
});
test("quiz uses brand or release year as a single hint", () => {
  assert.equal(quiz.hintFor({manufacturer: "Key", releaseDate: "1999"}), "ブランド：Key");
  assert.equal(quiz.hintFor({releaseDate: "1999/01/01"}), "発売年：1999年");
  assert.equal(quiz.hintFor({}), "ヒント情報なし");
});

 test("quiz accepts edition names without accepting sequels or arbitrary subtitles", () => {
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン OVERDRIVE EDITION"}), true);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン OVERDRIVE EDITION 初回版"}), true);
  assert.equal(quiz.isCorrect("グリーングリーン OVERDRIVE EDITION", {title: "グリーングリーン"}), true);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン2"}), false);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン2 OVERDRIVE EDITION"}), false);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン 別の物語"}), false);
  assert.equal(quiz.isCorrect("Kanon", {title: "Windowsソフト Kanon [Limited Edition]"}), true);
  assert.equal(quiz.isCorrect("CLANNAD", {title: "CLANNAD FULL VOICE"}), false);
  assert.equal(quiz.isCorrect("Kanon", {title: "Kanon 通常版"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品 [Special Edition]"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品 DELUXE EDITION"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品 [Collector's Edition]"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品 EDITION"}), false);
  assert.equal(quiz.uniquePool([product(1, 1, "グリーングリーン"), product(2, 1, "グリーングリーン OVERDRIVE EDITION")], "easy").length, 1);
});

test("quiz accepts omitted delimited subtitles but rejects sequel numbers and arbitrary prefixes", () => {
  assert.equal(quiz.isCorrect("顔のない月", {title: "顔のない月-待宵の双椿- [初回限定版]"}), true);
  assert.equal(quiz.isCorrect("顔のない月 待宵の双椿", {title: "顔のない月-待宵の双椿- [初回限定版]"}), true);
  assert.equal(quiz.isCorrect("顔のない月", {title: "顔のない月 ～待宵の双椿～"}), true);
  assert.equal(quiz.isCorrect("顔のない月", {title: "顔のない月：待宵の双椿"}), true);
  assert.equal(quiz.isCorrect("顔のない月", {title: "顔のない月 - 待宵の双椿"}), true);
  assert.equal(quiz.isCorrect("顔のない", {title: "顔のない月-待宵の双椿-"}), false);
  assert.equal(quiz.isCorrect("顔のない月-別の副題-", {title: "顔のない月-待宵の双椿-"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品2 - 副題 -"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品-2-"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品 - II -"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品：第2章"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品 - Episode 2 -"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品-別作品"}), false);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン OVERDRIVE EDITION"}), true);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン2"}), false);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン 別の物語"}), false);
  assert.equal(quiz.isCorrect("Fate", {title: "Fate/stay night"}), false);
  assert.equal(quiz.isCorrect("CLANNAD", {title: "CLANNAD FULL VOICE"}), false);
  assert.equal(quiz.isCorrect("Kanon", {title: "Windowsソフト Kanon [Limited Edition]"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品 - Little Story -"}), true);
});

test("quiz strips known numbered reissue collection prefixes before handling subtitles", () => {
  assert.equal(quiz.isCorrect("腐り姫", {title: "Liar-soft Selection 01 腐り姫-euthanasia-"}), true);
  assert.equal(quiz.isCorrect("腐り姫 euthanasia", {title: "Liar-soft Selection 01 腐り姫-euthanasia-"}), true);
  assert.equal(quiz.isCorrect("腐り姫", {title: "Windowsソフト Liar-soft Selection 01 腐り姫-euthanasia- [初回限定版]"}), true);
  assert.equal(quiz.isCorrect("腐り姫", {title: "[Liar-soft Selection 01] 腐り姫-euthanasia-"}), true);
  assert.equal(quiz.isCorrect("腐り姫", {title: "ライアーソフト セレクション 01 腐り姫-euthanasia-"}), true);
  assert.equal(quiz.isCorrect("腐り姫", {title: "LIAR-SOFT SELECTION No.01: 腐り姫-euthanasia-"}), true);
  assert.equal(quiz.isCorrect("腐り", {title: "Liar-soft Selection 01 腐り姫-euthanasia-"}), false);
  assert.equal(quiz.isCorrect("腐り姫", {title: "Liar-soft Selection 01 腐り姫2-euthanasia-"}), false);
  assert.equal(quiz.isCorrect("Liar-soft", {title: "Liar-soft Selection 01 腐り姫-euthanasia-"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "Other Selection 01 作品"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "Liar-soft Selection 01 作品2"}), false);
  assert.equal(quiz.uniquePool([product(1, 1, "腐り姫-euthanasia-"), product(2, 1, "Liar-soft Selection 01 腐り姫-euthanasia-")], "easy").length, 1);
});

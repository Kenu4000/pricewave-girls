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
test("quiz normalizes titles but retains sequel numbers", () => {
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

test("quiz ignores editions and subtitle labels but preserves sequel numbers", () => {
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン OVERDRIVE EDITION"}), true);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン OVERDRIVE EDITION 初回版"}), true);
  assert.equal(quiz.isCorrect("グリーングリーン OVERDRIVE EDITION", {title: "グリーングリーン"}), true);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン2"}), false);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン2 OVERDRIVE EDITION"}), false);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン 別の物語"}), true);
  assert.equal(quiz.isCorrect("Kanon", {title: "Windowsソフト Kanon [Limited Edition]"}), true);
  assert.equal(quiz.isCorrect("CLANNAD", {title: "CLANNAD FULL VOICE"}), true);
  assert.equal(quiz.isCorrect("Kanon", {title: "Kanon 通常版"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品 [Special Edition]"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品 DELUXE EDITION"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品 [Collector's Edition]"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品 EDITION"}), true);
  assert.equal(quiz.uniquePool([product(1, 1, "グリーングリーン"), product(2, 1, "グリーングリーン OVERDRIVE EDITION")], "easy").length, 1);
});

test("quiz allows optional subtitles and small title mistakes, not different sequels", () => {
  assert.equal(quiz.isCorrect("顔のない月", {title: "顔のない月-待宵の双椿- [初回限定版]"}), true);
  assert.equal(quiz.isCorrect("顔のない月 待宵の双椿", {title: "顔のない月-待宵の双椿- [初回限定版]"}), true);
  assert.equal(quiz.isCorrect("顔のない月", {title: "顔のない月 ～待宵の双椿～"}), true);
  assert.equal(quiz.isCorrect("顔のない月", {title: "顔のない月：待宵の双椿"}), true);
  assert.equal(quiz.isCorrect("顔のない月", {title: "顔のない月 - 待宵の双椿"}), true);
  assert.equal(quiz.isCorrect("顔のない", {title: "顔のない月-待宵の双椿-"}), true);
  assert.equal(quiz.isCorrect("顔のない月-別の副題-", {title: "顔のない月-待宵の双椿-"}), true);
  assert.equal(quiz.isCorrect("作品", {title: "作品2 - 副題 -"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品-2-"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品 - II -"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品：第2章"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品 - Episode 2 -"}), false);
  assert.equal(quiz.isCorrect("作品", {title: "作品-別作品"}), false);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン OVERDRIVE EDITION"}), true);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン2"}), false);
  assert.equal(quiz.isCorrect("グリーングリーン", {title: "グリーングリーン 別の物語"}), true);
  assert.equal(quiz.isCorrect("Fate", {title: "Fate/stay night"}), false);
  assert.equal(quiz.isCorrect("CLANNAD", {title: "CLANNAD FULL VOICE"}), true);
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

test("quiz ignores stacked complete versions, media, remasters, bonus and condition labels", () => {
  const variants = [
    "みずいろ完全版", "みずいろ [完全版]", "みずいろ 完全限定版", "みずいろ 初回生産限定版",
    "みずいろ フルボイス版 廉価版", "みずいろ (DVD-ROM版) [初回特典付き]",
    "みずいろ (ランクB)", "みずいろ COMPLETE EDITION",
    "みずいろ FULL VOICE", "みずいろ HD REMASTER",
    "みずいろ ～完全版～", "みずいろ 20周年記念版", "みずいろ 2001年版",
    "みずいろ Windows 10対応版", "みずいろ [予約特典CD付]",
  ];
  for (const title of variants) {
    assert.ok(quiz.isCorrect("みずいろ", {title}), title);
    assert.ok(quiz.isCorrect(title, {title:"みずいろ"}), title);
  }
  assert.equal(quiz.uniquePool([product(1, 1, "みずいろ"), ...variants.map((title,i)=>product(2+i,1,title))], "easy").length, 1);
});

test("quiz accepts kana variations, punctuation, romaji, and small typos", () => {
  const pairs = [
    ["ゆうふぉりあ", "ユーフォリア"],
    ["ゆふおりあ", "ユーフォリア"],
    ["ｶﾉﾝ", "カノン"],
    ["かのん", "Kanon"],
    ["KANON", "カノン"],
    ["エア", "AIR"],
    ["くらなど", "CLANNAD FULL VOICE"],
    ["サマーポケッツ", "Summer Pockets Reflection Blue"],
    ["フェイトステイナイト", "Fate/stay night"],
    ["ユーフォーリア", "euphoria"],
    ["しゆがあ", "シュガー"],
    ["ぐりさぃあ", "グリザイア"],
    ["リベリオンス", "リベリオンズ"],
    ["パラレロクラム", "パラレログラム"],
    ["パラレログラ", "パラレログラム"],
    ["パラレロルガム", "パラレログラム"],
    ["グリーングリン", "グリーングリーン"],
    ["パラログラム", "パラレログラム"],
    ["Knaon", "Kanon"],
    ["ＣＬＡＮＮＡＤ！", "CLANNAD"],
  ];
  for (const [guess,title] of pairs) assert.ok(quiz.isCorrect(guess,{title}), guess+" / "+title);
  for (const [guess,title] of [["あ","カノン"],["かの","カノン"],["別作品","顔のない月"],["グリーン","グリーングリーン"],["CLANNAD","Kanon"]]) {
    assert.equal(quiz.isCorrect(guess,{title}),false,guess+" / "+title);
  }
});

test("quiz accepts a real main title without the plain-space Japanese or English subtitle", () => {
  assert.ok(quiz.isCorrect("リベリオンズ",{title:"リベリオンズ Secret Game 2nd Stage BOOSTED EDITION"}));
  assert.ok(quiz.isCorrect("Summer Pockets",{title:"Summer Pockets Reflection Blue"}));
  assert.ok(quiz.isCorrect("みずいろ",{title:"みずいろ (夏の物語)"}));
  assert.ok(quiz.isCorrect("みずいろ",{title:"みずいろ - 夏の200日間 -"}));
  assert.ok(quiz.isCorrect("グリーングリーン2",{title:"グリーングリーン II 完全版"}));
  const sequels=[
    ["グリーングリーン","グリーングリーン2"],
    ["グリーングリーン","グリーングリーン 2 副題"],
    ["グリーングリーン","グリーングリーン - 第2章"],
    ["グリーングリーン","グリーングリーン II - 副題"],
    ["グリーングリーン2","グリーングリーン3 完全版"],
    ["Summer Pockets","Summer Pockets 2 Deluxe Edition"],
    ["Summer Pockets","Summer Pockets Reflection Blue 2"],
  ];
  for(const [guess,title] of sequels) assert.equal(quiz.isCorrect(guess,{title}),false,guess+" / "+title);
});

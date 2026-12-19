import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const scannerSource = readFileSync(new URL("../public/jan-scanner/scanner.js", import.meta.url), "utf8");
const decoderSource = readFileSync(new URL("../public/jan-scanner/zxing-browser.min.js", import.meta.url), "utf8");

test("カメラ読取はチェックディジットを確認し、JANの完全一致だけで商品を特定する", () => {
  const listener = () => {};
  const context = vm.createContext({
    URL,
    document: { currentScript: { src: "https://example.com/pricewave/jan-scanner/scanner.js" }, addEventListener: listener },
    addEventListener: listener,
  });
  vm.runInContext(scannerSource, context);
  const scanner = context.PricewaveJanScanner;
  assert.equal(scanner.normalize("４５６０１００３３３５９１"), "4560100333591");
  assert.equal(scanner.normalize("4560100333592"), null);
  assert.equal(scanner.normalize("49012347"), "49012347");
  assert.equal(scanner.normalize("00000000"), null);
  const found = scanner.matches([
    { id: 1, janCode: "4560100333591" },
    { id: 2, janCode: "4560100333065" },
    { id: 3, title: "4560100333591" },
    { id: 4, janCode: "4560100333591" },
  ], "4560100333591");
  assert.deepEqual(Array.from(found, (product: { id: number }) => product.id), [1, 4]);
  assert.equal(scanner.matches([{ id: 1, janCode: "4560100333591" }], "4560100333592").length, 0);
});

const L = ["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"];
const G = ["0100111","0110011","0011011","0100001","0011101","0111001","0000101","0010001","0001001","0010111"];
const parity = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"];
const invert = (value: string) => [...value].map(bit => bit === "0" ? "1" : "0").join("");

function barcodeCanvas(code: string) {
  const left = code.length === 13
    ? [...code.slice(1, 7)].map((digit, index) => (parity[Number(code[0])][index] === "L" ? L : G)[Number(digit)]).join("")
    : [...code.slice(0, 4)].map(digit => L[Number(digit)]).join("");
  const right = [...code.slice(code.length === 13 ? 7 : 4)].map(digit => invert(L[Number(digit)])).join("");
  const bits = "101" + left + "01010" + right + "101";
  const module = 6;
  const quiet = 12 * module;
  const width = bits.length * module + quiet * 2;
  const height = 180;
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] !== "1") continue;
    for (let y = 20; y < height - 20; y++) {
      for (let x = quiet + i * module; x < quiet + (i + 1) * module; x++) {
        const p = (y * width + x) * 4;
        rgba[p] = rgba[p + 1] = rgba[p + 2] = 0;
      }
    }
  }
  return { width, height, getContext: () => ({ getImageData: () => ({ data: rgba }) }) };
}

test("同梱の実デコーダで生成したEAN-8・EAN-13バーコード画像を読み取る", () => {
  const context = vm.createContext({ window: {}, Uint8ClampedArray });
  vm.runInContext(decoderSource, context);
  const zxing = context.ZXingBrowser;
  const reader = new zxing.BrowserMultiFormatReader();
  reader.possibleFormats = [zxing.BarcodeFormat.EAN_13, zxing.BarcodeFormat.EAN_8];
  for (const code of ["4560100333591", "49012347"]) {
    assert.equal(reader.decodeFromCanvas(barcodeCanvas(code)).getText(), code);
  }
});

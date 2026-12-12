// Workers-only: the compiled HarfBuzz WASM and the Noto Sans fonts (ArrayBuffers), bundled by
// wrangler (.wasm is CompiledWasm by default; .ttf is a Data rule in wrangler.toml). worker.js
// imports this lazily, only when it builds a PDF in Malayalam, Hindi or Tamil — Node (tests)
// can't import .wasm/.ttf and reads the files from vendor/ instead.
import wasm from './vendor/harfbuzz/harfbuzz.wasm';
import ml from './vendor/fonts/NotoSansMalayalam-Regular.ttf';
import hi from './vendor/fonts/NotoSansDevanagari-Regular.ttf';
import ta from './vendor/fonts/NotoSansTamil-Regular.ttf';

export default {wasm,fonts:{ml,hi,ta}};

// The same proof-of-work in Rust compiled to WebAssembly. Build: cd scripts/bench/pow-wasm && cargo build --release --target wasm32-unknown-unknown ; run: bun scripts/bench/pow-wasm.ts
import fs from 'node:fs'; import crypto from 'node:crypto'
const wasm = await WebAssembly.instantiate(fs.readFileSync(new URL('pow-wasm/target/wasm32-unknown-unknown/release/powwasm.wasm', import.meta.url)))
const ex = wasm.instance.exports as any
const mem = new Uint8Array(ex.memory.buffer)
function lz(buf: Buffer){let c=0;for(let i=0;i<buf.length;i++){if(buf[i]===0)c+=8;else{let b=buf[i];while((b&0x80)===0){c++;b<<=1}break}}return c}
for (const d of [16, 20, 22]) {
  let tot = 0, ok = true
  for (let k = 0; k < 5; k++) {
    const ch = crypto.randomBytes(32).toString('hex'); const e = Buffer.from(ch)
    mem.set(e, ex.buf()); const t = performance.now()
    const n = Number(ex.solve(e.length, d, 100_000_000n)); tot += performance.now() - t
    const h = crypto.createHash('sha256').update(ch + n).digest(); if (lz(h) < d) ok = false
  }
  console.log('wasm difficulty', d, 'avg ms', (tot / 5).toFixed(1), 'verified', ok)
}

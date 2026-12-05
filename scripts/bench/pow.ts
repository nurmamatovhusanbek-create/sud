// The captcha proof-of-work (lib/billing.ts solvePow) as JS runs it. Real difficulty on recaptcha.sud.uz (Dec 2026): 16.
// Run: bun scripts/bench/pow.ts
import crypto from 'node:crypto'
function lz(buf: Buffer){let c=0;for(let i=0;i<buf.length;i++){if(buf[i]===0)c+=8;else{let b=buf[i];while((b&0x80)===0){c++;b<<=1}break}}return c}
function solve(ch: string, d: number){let n=0;const s=Date.now();while(true){const h=crypto.createHash('sha256').update(ch+n.toString()).digest();if(lz(h)>=d)return{n,ms:Date.now()-s};n++}}
for (const d of [16,18,20,22]) { const r=[]; for(let k=0;k<5;k++) r.push(solve('challenge-'+k+Math.random(),d)); console.log('difficulty',d,'avg nonces',Math.round(r.reduce((a,x)=>a+x.n,0)/5),'avg ms',Math.round(r.reduce((a,x)=>a+x.ms,0)/5)) }
const t=performance.now(); let x=0; for(let i=0;i<300000;i++){crypto.createHash('sha256').update('abc'+i).digest(); x++}; console.log('µs per hash', ((performance.now()-t)*1000/x).toFixed(2))

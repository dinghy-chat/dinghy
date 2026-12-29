// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
export const styles = `
@font-face{font-family:Hanken;src:url(/assets/fonts/hanken-grotesk-latin-wght-normal.woff2);font-weight:100 900;font-display:swap}
@font-face{font-family:Gabarito;src:url(/assets/fonts/gabarito-latin-wght-normal.woff2);font-weight:400 900;font-display:swap}
:root{color-scheme:light dark;--ink:light-dark(#0b2239,#eef2f6);--sub:light-dark(#526579,#a4b5c9);--line:light-dark(#e1e4e6,#314054);--panel:light-dark(#fff,#112133);--wash:light-dark(#f6f7f9,#091625);--blue:light-dark(#1457d6,#8ab8ff);--warn:light-dark(#965400,#ffd387)}
*{box-sizing:border-box}
body{margin:0 auto;padding:24px;max-width:1120px;background:var(--wash);color:var(--ink);font:16px/1.45 Hanken,system-ui,sans-serif;font-variant-numeric:tabular-nums}
a{color:var(--blue);text-decoration:none;font-weight:650}a:hover{text-decoration:underline}
h1,h2,h3,strong{margin:0;font:650 23px/1.2 Gabarito,system-ui,sans-serif;letter-spacing:-.02em}
h2{font-size:21px}h3{font-size:17px}
p,small{color:var(--sub);font-size:14px}p{margin:6px 0 16px}small{display:block}
header,nav,.links,.axis,.filters,summary,.line{display:flex;align-items:center;gap:12px}
header a,.reason{margin-left:auto}
nav{margin:14px 0 24px;gap:24px;overflow:auto;border-bottom:1px solid var(--line)}
nav a{padding:10px 0;color:var(--ink)}
.axis,.line{justify-content:space-between}
.cards,.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:14px 0}
.grid{grid-template-columns:repeat(2,minmax(0,1fr))}
.card,section{background:var(--panel);padding:20px;border:1px solid var(--line);border-radius:16px;scroll-margin-top:16px}
section+section{margin-top:14px}.grid section{margin:0}
.card strong{display:block;font-size:30px;margin:5px 0}
.card small:first-child{font-weight:700;color:var(--ink)}
section .card{padding:12px 0;border:none}
section .cards{margin-bottom:0}
.filters{gap:7px;flex-wrap:wrap}
input,button,select{font:inherit;font-size:14px;padding:8px 12px;border:1px solid var(--line);border-radius:9px;background:var(--panel);color:var(--ink)}
input{width:100%;margin:12px 0;font-size:16px}output{display:block;font-weight:700}
button,summary{cursor:pointer;font-weight:650}
button:hover,input:focus{border-color:var(--blue)}
button[aria-pressed=true]{background:var(--ink);color:var(--panel)}
details{border-top:1px solid var(--line)}
summary{list-style:none;padding:14px 0;overflow-wrap:anywhere}
summary::-webkit-details-marker{display:none}
summary:after{content:"+";font-size:21px;color:var(--sub)}
details[open] summary:after{content:"−"}
summary small{font-weight:450}
.reason{flex:none;text-align:right;font-size:15px;max-width:52%}
.warn{color:var(--warn);font-weight:700}
.inside{padding:16px;border-radius:12px;margin:0 0 16px;background:var(--wash)}
.inside .grid{margin:0;gap:32px}.links{flex-wrap:wrap;font-size:14px}.links:not(:empty){margin-top:14px}
.line{padding:9px 0;font-size:15px;overflow-wrap:anywhere}
.line+.line{border-top:1px solid var(--line)}
.line b{text-align:right}
#count{margin:10px 0 0}
.bars{height:110px;display:flex;align-items:end;gap:2px;border-bottom:1px solid var(--line);margin:10px 0 4px}
.bars i{flex:1;max-width:34px;background:var(--blue);border-radius:3px 3px 0 0}
.bars i:hover{background:#ffc917}
.chart{padding:12px 0}
.scroll{overflow:auto}table{width:100%;font-size:14px;border-collapse:collapse;white-space:nowrap}td,th{padding:8px;text-align:right;border-bottom:1px solid var(--line)}
@media(max-width:780px){
body{padding:14px}.cards{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.grid{grid-template-columns:minmax(0,1fr)}.inside .grid{gap:0}
section,.card,.inside{padding:14px}
h1,h2{font-size:19px}strong,.card strong{font-size:24px}
p,small,button,.links{font-size:13px}
nav{gap:0 16px;flex-wrap:wrap;font-size:14px}nav a{padding:5px 0}header a{font-size:14px}
.line,.reason,summary{font-size:14px}.filters{gap:5px}button{padding:7px 9px}
}
`;

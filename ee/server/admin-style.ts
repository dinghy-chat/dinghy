// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
// The colors are the operator app's, from apps/operator/public/app.css.
export const styles = `
@font-face{font-family:Hanken;src:url(/assets/fonts/hanken-grotesk-latin-wght-normal.woff2);font-weight:100 900;font-display:swap}
@font-face{font-family:Gabarito;src:url(/assets/fonts/gabarito-latin-wght-normal.woff2);font-weight:400 900;font-display:swap}
:root{color-scheme:light dark;
--ink:light-dark(#0b2239,#eef2f6);--on-ink:light-dark(#fff,#0b2239);--sub:light-dark(#526173,#a3b1c1);
--page:light-dark(#f3f2ee,#0b141d);--panel:light-dark(#fff,#131e2a);--soft:light-dark(#f1f0ec,#1c2937);--soft-hover:light-dark(#e8e6e0,#243344);
--line:light-dark(#e6e4dd,#263443);--field:light-dark(#8f8b80,#62758b);
--blue:light-dark(#1457d6,#8ab8ff);--data:light-dark(#1f6bff,#5b93f5);--data-pale:light-dark(#cfe0ff,#223e66);
--sea:light-dark(#3a80ff,#3f78d6);--sea-deep:light-dark(#0f52d6,#1d4486);--sky:light-dark(#e6f0ff,#14263c);--sky-line:light-dark(#c9dcf7,#27405f);
--good:light-dark(#0b7a53,#3fcf98);--good-soft:light-dark(#e3f3ec,#173630);
--warn:light-dark(#7a5600,#ffd66b);--warn-soft:light-dark(#fdf3d7,#3a3115);--warn-fill:light-dark(#b88000,#d99a00);
--bad:light-dark(#b9261d,#ff8f87);--bad-soft:light-dark(#fdeceb,#3b2028);
--display:Gabarito,Hanken,system-ui,sans-serif;--rail:216px}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html{scroll-padding-top:20px}
body{margin:0;min-height:100dvh;display:grid;grid-template-columns:var(--rail) minmax(0,1fr);background:var(--page);color:var(--ink);font:15px/1.45 Hanken,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--blue);font-weight:650;text-decoration:none}a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.view{scroll-margin-top:100px}.view:focus{outline:none}
h1,h2,h3,h4,p,ul,ol,fieldset{margin:0;padding:0;border:0}
ul,ol{list-style:none}
h1,h2,h3,strong{font-family:var(--display);font-weight:650;letter-spacing:-.02em;line-height:1.2}
h1{font-size:20px}h2{font-size:28px}h3{font-size:18px}
h4{font-size:13px;font-weight:650;color:var(--ink)}
strong{display:block;font-size:30px}
p,small{color:var(--sub);font-size:13.5px}small{display:block}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.icon{width:20px;height:20px;flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}

header{position:sticky;top:0;height:100dvh;padding:24px 12px 20px 16px;display:flex;flex-direction:column;gap:24px;overflow:auto}
.brand{white-space:nowrap;display:flex;align-items:center;gap:10px;padding:0 6px}.brand img{display:block}
nav{display:grid;gap:3px}
nav a{display:flex;align-items:center;gap:11px;padding:9px 10px;border-radius:11px;color:var(--ink);font-weight:600}
nav a:hover{background:var(--soft-hover);text-decoration:none}
nav a[aria-current]{background:var(--ink);color:var(--on-ink)}
nav .badge,nav .dot{margin-left:auto}
.badge{min-width:22px;padding:1px 7px;border-radius:99px;background:#ffc917;color:#0b2239;font-size:12.5px;font-weight:700;text-align:center}
.dot{width:9px;height:9px;border-radius:50%;background:var(--good)}.dot.bad{background:var(--bad)}
nav [aria-current] .dot{box-shadow:0 0 0 2px var(--on-ink)}
.foot{margin-top:auto;display:grid;gap:8px;padding:0 10px;font-size:14px;justify-items:start}

main{padding:20px 32px 40px 16px;width:100%;max-width:1360px}
.view+.view{margin-top:56px}
@media screen and (scripting:enabled){.view:not(.on){display:none}.view+.view{margin-top:0}}
.head{display:flex;align-items:center;flex-wrap:wrap;gap:4px 20px;min-height:40px;margin-bottom:16px}
.head p{flex:1 1 320px;padding-top:6px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:20px 22px;min-width:0}
.view>*+*:not(.note){margin-top:16px}.view>.head+*{margin-top:0}
.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.axis{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.note{margin:12px 4px 0}
.big{font-size:38px}
.good{color:var(--good)}.warn{color:var(--warn)}.bad{color:var(--bad)}

.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:99px;background:var(--soft);color:var(--ink);font-size:13px;font-weight:650;line-height:1.4}
.pill::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:currentColor}
.pill.quiet{color:var(--sub)}
.pill.good,.sign.good{background:var(--good-soft);color:var(--good)}
.pill.warn,.sign.warn{background:var(--warn-soft);color:var(--warn)}
.pill.bad,.sign.bad{background:var(--bad-soft);color:var(--bad)}
.button,.filters button{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border:0;border-radius:10px;background:var(--soft);color:var(--ink);font:650 13.5px/1.3 Hanken,system-ui,sans-serif;white-space:nowrap;cursor:pointer}
.button:hover,.filters button:hover{background:var(--soft-hover);text-decoration:none}

.periods{margin-left:auto;display:flex;padding:3px;border-radius:12px;background:var(--soft-hover)}
.periods label{position:relative;cursor:pointer}
.periods input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer}
.periods span{display:block;padding:6px 13px;border-radius:9px;font-size:13.5px;font-weight:650;color:var(--sub)}
.periods :checked+span{background:light-dark(#fff,#3a4d64);color:var(--ink);box-shadow:0 1px 3px rgb(11 34 57/.14)}
.periods :focus-visible+span{outline:2px solid var(--ink);outline-offset:1px}
.range{display:none}
#overview:has([value="90"]:checked) .range-90,#overview:has([value="30"]:checked) .range-30,#overview:has([value="7"]:checked) .range-7{display:block}
#overview:has([value="30"]:checked) .within-90,#overview:has([value="7"]:checked) :is(.within-90,.within-30){display:none}

.deck{display:grid;gap:16px;grid-template-columns:minmax(0,1.75fr) minmax(320px,1fr);grid-template-areas:"hero triage" "tiles triage";grid-template-rows:auto 1fr}
.hero{grid-area:hero;background:var(--sky);border-color:var(--sky-line);padding-bottom:14px}
.hero strong{font-size:52px;line-height:1.1}
.risks{display:flex;flex-wrap:wrap;gap:6px}
.hero .risks .pill{background:var(--panel)}
a.pill:hover{text-decoration:none;box-shadow:inset 0 0 0 1px currentColor}
.change{margin-top:2px}.change b{color:var(--ink)}
.blank{padding:28px 0}
.plot{position:relative;touch-action:pan-y}
.slots{display:flex;position:absolute;inset:0}
.slots i{position:relative;flex:1 1 0;min-width:0}
.dates{display:flex;justify-content:space-between;margin-top:6px;color:var(--sub);font-size:12.5px}

.sea{--height:176px;height:var(--height);margin-top:52px;--gutter:44px;--now:60px}
.gridlines span{position:absolute;left:0;right:0;height:0;border-top:1px solid var(--sky-line);font-size:12.5px;line-height:16px;color:var(--sub)}
.sea svg:not(.boat){position:absolute;left:var(--gutter);top:0;width:calc(100% - var(--gutter) - var(--now) + 1px);height:100%;fill:url(#water)}
.water{position:absolute;width:0;height:0}#water stop{stop-color:var(--sea)}#water stop+stop{stop-color:var(--sea-deep)}
.now{position:absolute;right:0;bottom:0;width:var(--now);background:linear-gradient(var(--sea),var(--sea-deep)) bottom/100% var(--height);border-radius:0 0 10px 0}
.boat{position:absolute;left:50%;bottom:calc(100% - 9px);width:46px;margin-left:-23px;color:var(--ink);transform-origin:50% 90%}
@media(prefers-reduced-motion:no-preference){.boat{animation:float 5s ease-in-out infinite}}
@keyframes float{0%,100%{transform:rotate(-2.5deg)}50%{transform:translateY(2px) rotate(2.5deg)}}
.sea .slots{left:var(--gutter)}
.sea .slots i:last-child{flex:none;width:var(--now)}
.sea .marked[style]::before{content:"";position:absolute;left:50%;top:0;bottom:0;border-left:1px solid var(--ink)}
.sea .marked[style]::after{content:"";position:absolute;left:50%;top:var(--y);width:12px;height:12px;margin:-6px 0 0 -5.5px;border-radius:50%;background:#ffc917;border:2px solid var(--ink)}
.sea+.dates{padding-left:44px}.sea+.dates span:last-child{width:60px;text-align:center}

.tiles{grid-area:tiles;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.tile{display:flex;flex-direction:column;padding:18px}
.tile h3{font-size:16px}.tile strong{margin:4px 0 2px}
.tile .range{margin-top:auto}.tile .change{margin-top:10px}
.daily-columns{height:78px;margin-top:20px;border-top:1px solid var(--line);border-bottom:1px solid var(--field)}
.most{position:absolute;right:0;bottom:100%;font-size:12px;color:var(--sub)}
.daily-columns .slots i b,.daily-columns .slots i u{position:absolute;bottom:0;left:max(.5px,6%);right:max(.5px,6%);max-width:24px;margin:auto;min-height:1px;background:var(--data);border-radius:min(3px,20%) min(3px,20%) 0 0}
.daily-columns .slots i u{background:var(--data-pale)}
.range-90 .slots i :is(b,u){left:0;right:-.5px;border-radius:0}
.caution .slots i b{background:var(--warn-fill)}
.daily-columns .marked{background:var(--soft-hover)}
#tip{position:fixed;z-index:9;transform:translate(-50%,-100%);display:grid;padding:7px 11px;border-radius:10px;background:var(--ink);color:var(--on-ink);font-size:13px;line-height:1.35;white-space:nowrap;pointer-events:none;box-shadow:0 8px 24px rgb(11 34 57/.2)}
#tip span{opacity:.8}

.triage{grid-area:triage;display:flex;flex-direction:column}
.triage ul{margin:8px -10px 12px}
.triage li{display:flex;align-items:center;gap:12px;padding:0 10px;border-radius:12px}
.triage li+li{border-top:1px solid var(--line);border-radius:0}
.sign{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:11px}
.what{flex:1;min-width:0;padding:12px 0;color:var(--ink);font-weight:450;overflow-wrap:anywhere}
.what b,.what span{display:block}.what b{font-weight:700}.what span{font-size:14px}
.what:hover{text-decoration:none}.what:hover b{text-decoration:underline}
.calm .sign:not(.good){background:var(--soft);color:var(--sub)}
.calm{display:flex;align-items:center;gap:12px;padding:20px 0}
.jumps{margin-top:auto;display:grid;font-size:14px}
.jumps a{padding:9px 0;border-top:1px solid var(--line);color:var(--ink);font-weight:500}
.jumps a::after{content:"→";float:right;color:var(--sub)}

summary{cursor:pointer;list-style:none}summary::-webkit-details-marker{display:none}
.daily{padding:0}.daily summary{padding:15px 22px;font-weight:650}
summary::after{content:"";flex:none;width:8px;height:8px;border:solid var(--sub);border-width:0 2px 2px 0;transform:rotate(45deg);transition:transform .15s}
details[open]>summary::after{transform:rotate(225deg)}
.daily summary{display:flex;align-items:center;justify-content:space-between}
.scroll{overflow:auto;max-height:440px;border-top:1px solid var(--line)}
table{width:100%;border-collapse:separate;border-spacing:0;font-size:13.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
td,th{padding:9px 14px;text-align:right;border-bottom:1px solid var(--line)}
th{font-weight:650}thead th{position:sticky;top:0;background:var(--panel)}
th:first-child{text-align:left;padding-left:22px;position:sticky;left:0;background:var(--panel)}thead th:first-child{z-index:1}

.roster{padding:18px 0 14px}
.search{position:relative;display:block;margin:0 22px 12px}
.search .icon{position:absolute;left:12px;top:12px;color:var(--sub)}
input:not([type=radio]){width:100%;height:44px;padding:0 13px;border:1px solid var(--field);border-radius:12px;background:var(--panel);color:var(--ink);font:16px Hanken,system-ui,sans-serif}
.search input{padding-left:41px!important}
.filters{display:flex;flex-wrap:wrap;gap:6px;margin:0 22px 16px}
.filters span{font-weight:500;color:var(--sub)}
.filters [aria-pressed=true]{background:var(--ink);color:var(--on-ink)}.filters [aria-pressed=true] span{color:inherit}
.columns,#rows summary{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1.2fr) minmax(130px,.6fr) 12px;align-items:center;gap:20px;padding:0 24px 0 22px}
.columns{padding-block:8px;border-top:1px solid var(--line);font-size:12.5px;font-weight:600;color:var(--sub)}
#rows details{border-top:1px solid var(--line);scroll-margin-top:12px}
#rows summary{min-height:66px;padding-block:10px}
#rows summary:hover{background:light-dark(#f8f7f4,#172230)}
#rows summary:focus-visible{outline-offset:-3px;border-radius:8px}
.who{display:flex;align-items:center;gap:12px;min-width:0}.who>span{min-width:0;overflow-wrap:anywhere}.who b{display:block;font-weight:700}
.letter{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:11px;background:var(--sky);color:var(--ink);font:650 16px var(--display)}
.state small{margin-top:3px}
.answers{font-variant-numeric:tabular-nums;font-size:14px;font-weight:600}.answers small{display:inline;font-weight:400}
#count{margin:0;padding:14px 22px 0;border-top:1px solid var(--line)}
.inside{padding:4px 22px 20px 70px}
.issues{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px}
.facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px 32px}
.facts h4{margin-bottom:4px;color:var(--sub)}
.links{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}

.line{display:flex;justify-content:space-between;gap:16px;padding:8px 0;font-size:14px;overflow-wrap:anywhere}
.line+.line,.meter+.line{border-top:1px solid var(--line)}
.line b{text-align:right;font-weight:650}
.meter{display:block;height:8px;border-radius:99px;background:var(--data-pale);overflow:hidden}
.meter i{display:block;height:100%;border-radius:99px;background:var(--data)}
.meter.warn{background:var(--warn-soft)}.meter.warn i{background:var(--warn-fill)}
.line+.meter{height:5px;margin:-1px 0 9px}.answers .meter{height:5px;margin-top:5px}
.part{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 16px;padding:9px 0;font-size:14px;overflow-wrap:anywhere}
.part b{font-weight:650;font-variant-numeric:tabular-nums}
.part em{display:inline-block;min-width:44px;text-align:right;font-style:normal;font-weight:450;color:var(--sub)}
.part .meter{grid-column:1/-1;min-width:8px}
.key{display:inline-block;width:10px;height:10px;margin-right:6px;border-radius:3px;background:var(--data)}
.key.pale{margin-left:8px;background:var(--data-pale)}
.keys{margin:10px 0 4px}
.card>h3+p{margin-top:4px;max-width:80ch}

.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:16px 28px;margin:16px 0}
.figures:last-child{margin-bottom:2px}.card>.figures:first-child{margin-top:2px}
.figure strong{margin:4px 0 1px}
.funnel{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:28px;margin:20px 0 18px}
.funnel li>span{font-weight:600}.funnel .meter{height:12px;margin-top:10px}
#activation .pair{border-top:1px solid var(--line);padding-top:10px;column-gap:28px}
.more{border-radius:10px}.more summary{display:block;position:relative}
.more summary::after{position:absolute;left:-14px;top:14px;width:6px;height:6px;transform:rotate(-45deg)}
.more[open]>summary::after{transform:rotate(45deg)}
.more>div{margin-left:4px;padding-left:14px;border-left:2px solid var(--line)}
.mix{display:flex;gap:2px;height:28px;margin:14px 0 18px}
.mix i{flex-basis:0;min-width:4px;border-radius:4px}
.plan-cloud{background:light-dark(#7fa8f5,#2f62b8)}.plan-plus{background:light-dark(#1f6bff,#5b93f5)}.plan-business{background:light-dark(#0b3c9c,#b5d2ff)}
.plans{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}
.rate .meter{margin-top:12px}
.parts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 40px;margin:12px 0}
.fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin:14px 0;align-items:end;font-size:14px;font-weight:600}
.fields input{margin-top:6px}
output{display:block;font:650 20px var(--display)}

@media(max-width:1180px){
.deck{grid-template-columns:minmax(0,1fr);grid-template-areas:"hero" "triage" "tiles";grid-template-rows:none}
.facts{grid-template-columns:repeat(2,minmax(0,1fr))}.inside{padding-left:22px}
.facts>:last-child{grid-column:1/-1}
}
@media(max-width:820px){
body{display:block;padding-bottom:calc(66px + env(safe-area-inset-bottom))}
header{position:static;height:auto;flex-direction:row;align-items:center;padding:14px 16px 4px;overflow:visible}
.brand{padding:0;margin-right:auto}.brand img{width:30px;height:30px}h1{font-size:18px}
.foot{display:flex;margin:0;padding:0;gap:16px;white-space:nowrap}.foot small{display:none}
nav{position:fixed;z-index:5;inset:auto 0 0;grid-template-columns:repeat(6,minmax(0,1fr));gap:0;padding:6px 4px calc(6px + env(safe-area-inset-bottom));background:var(--panel);border-top:1px solid var(--line)}
nav a{position:relative;flex-direction:column;gap:2px;padding:6px 0 5px;font-size:11px;line-height:1.3}
nav .badge{position:absolute;top:1px;left:50%;margin-left:5px;min-width:18px;padding:0 5px;font-size:11px}
nav .dot{position:absolute;top:5px;left:50%;margin-left:9px}
main{padding:10px 16px 24px}
h2{font-size:24px}.head{margin-bottom:12px}
.pair,.parts{grid-template-columns:minmax(0,1fr)}
.parts{gap:0}
}
@media(max-width:640px){
.card{padding:16px;border-radius:16px}.daily{padding:0}
.hero strong{font-size:44px}.sea{--height:128px;--gutter:38px;--now:52px}.sea+.dates{padding-left:38px}.sea+.dates span:last-child{width:52px}.boat{width:40px;margin-left:-20px}
.tiles{grid-template-columns:minmax(0,1fr);gap:12px}.deck,.pair{gap:12px}
.head .periods{margin-left:auto}.periods span{padding:6px 10px}
.roster{padding:14px 0}.search,.filters{margin-inline:16px}
.filters{flex-wrap:nowrap;overflow:auto;margin-inline:0;padding:3px 16px}.filters button{flex:none}
.columns{display:none}
#rows summary{grid-template-columns:minmax(0,1fr) auto 12px;gap:8px 12px;padding:13px 18px 13px 16px}
.who{grid-column:1/3}.state{grid-column:1/3;grid-row:2;padding-left:48px;display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px}.state small{margin:0}.answers{grid-column:1/3;grid-row:3;padding-left:48px;margin-top:-6px}.answers .meter{display:none}
#rows summary::after{grid-column:3;grid-row:1}
.inside{padding:2px 16px 18px}.links{margin-top:12px}.facts,.fields{grid-template-columns:minmax(0,1fr)}
.funnel{grid-template-columns:minmax(0,1fr);gap:16px}
.funnel li{display:grid;grid-template-columns:30px minmax(0,1fr) auto;align-items:baseline;gap:2px 8px}.funnel strong{font-size:22px}
.funnel .meter{grid-column:1/-1;margin-top:2px}
.plans{gap:12px}.figures{grid-template-columns:repeat(2,minmax(0,1fr));gap:18px 16px}
}
@media(max-width:350px){nav a{font-size:10px;letter-spacing:-.02em}.foot{gap:10px;font-size:13px}.brand{gap:7px}h1{font-size:16px}}
@media(pointer:coarse){.button,.filters button{min-height:40px}.jumps a{padding-block:12px}.periods span{padding-block:9px}}
@media print{header,.periods{display:none}body{display:block}}
`;

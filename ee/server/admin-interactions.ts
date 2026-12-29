// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
// No requests or persistent browser state. Only the server can decide which rows to send.
export const interactions = `
const rows=[...document.querySelectorAll('#rows details')], filters=[...document.querySelectorAll('.filters button')], search=document.querySelector('input[type=search]');
let group='all';
function filter(){
  const query=search.value.trim().toLowerCase();
  for(const row of rows)row.hidden=!row.dataset.groups.split(' ').includes(group)||!row.querySelector('b').textContent.toLowerCase().includes(query);
  document.querySelector('#count').textContent=rows.filter(row=>!row.hidden).length+' of '+rows.length+' workspaces';
  for(const button of filters)button.setAttribute('aria-pressed',String(group===button.value));
}
function choose(name){group=name;filter()}
for(const button of filters)button.onclick=()=>choose(button.value);
search.oninput=filter;
for(const link of document.querySelectorAll('[data-filter]'))link.addEventListener('click',()=>{search.value='';choose(link.dataset.filter)});

// One view at a time. The address keeps it, so Back, Refresh and links to a card work.
const views=[...document.querySelectorAll('.view')], tabs=document.querySelectorAll('nav a');
function show(moved){
  const target=document.getElementById(location.hash.slice(1));
  const view=target?.closest('.view')??views[0];
  for(const item of views)item.classList.toggle('on',item===view);
  for(const tab of tabs)tab.hash==='#'+view.id?tab.setAttribute('aria-current','page'):tab.removeAttribute('aria-current');
  if(target?.matches('#rows details')){
    if(target.hidden){search.value='';choose('all')}
    target.open=true;
    target.scrollIntoView({block:'start'});
    target.querySelector('summary').focus({preventScroll:true});
  }else if(target&&target!==view)target.scrollIntoView({block:'start'});
  else if(moved){scrollTo(0,0);view.focus({preventScroll:true})}
}
window.addEventListener('hashchange',()=>show(true));
if(location.hash)show(false);
document.querySelector('.foot a[href=""]')?.addEventListener('click',event=>{event.preventDefault();location.reload()});

// The value of one day, under the pointer or from the arrow keys.
const tip=document.querySelector('#tip');
let marked;
function mark(day){
  marked?.classList.remove('marked');
  marked=day;
  tip.hidden=!day;
  if(!day)return;
  day.classList.add('marked');
  tip.children[0].textContent=day.dataset.value;
  tip.children[1].textContent=day.dataset.day;
  const at=day.getBoundingClientRect(), half=tip.offsetWidth/2;
  tip.style.left=Math.min(Math.max(at.left+at.width/2,half+8),document.documentElement.clientWidth-half-8)+'px';
  tip.style.top=at.top-8+'px';
}
for(const plot of document.querySelectorAll('.plot')){
  const days=[...plot.querySelectorAll('.slots i')];
  let index=days.length-1;
  plot.addEventListener('pointerover',event=>{const day=event.target.closest('.slots i');if(day)mark(day)});
  plot.addEventListener('pointerleave',()=>mark());
  plot.addEventListener('blur',()=>mark());
  plot.addEventListener('focus',()=>{if(plot.matches(':focus-visible'))mark(days[index])});
  plot.addEventListener('keydown',event=>{
    const steps={ArrowLeft:index-1,ArrowDown:index-1,ArrowRight:index+1,ArrowUp:index+1,PageDown:index-7,PageUp:index+7,Home:0,End:days.length-1};
    if(event.key==='Escape')return mark();
    if(!(event.key in steps))return;
    event.preventDefault();
    index=Math.min(Math.max(steps[event.key],0),days.length-1);
    plot.setAttribute('aria-valuenow',index+1);
    plot.setAttribute('aria-valuetext',days[index].dataset.day+': '+days[index].dataset.value);
    mark(days[index]);
  });
}
window.addEventListener('scroll',()=>mark(),{passive:true});

const payout=document.querySelector('#payout'), expenses=document.querySelector('#expenses'), balance=document.querySelector('#balance');
const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
function updateBalance(){
  const net=payout.valueAsNumber-expenses.valueAsNumber;
  const known=Number.isFinite(net)&&expenses.validity.valid&&payout.validity.valid;
  balance.textContent=known?'Net cash flow · '+currency.format(net):'Enter both amounts.';
  balance.className=known?(net<0?'bad':'good'):'';
}
payout.oninput=expenses.oninput=updateBalance;
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
`;

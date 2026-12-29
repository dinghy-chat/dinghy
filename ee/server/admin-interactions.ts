// Licensed under the Dinghy Enterprise License. See ee/LICENSE.
// No requests or persistent browser state. Only the server can decide which rows to send.
export const interactions = `
const rows=[...document.querySelectorAll('#rows details')], filters=document.querySelectorAll('.filters button'), search=document.querySelector('input');
let group='all';
function match(row,key){return row.dataset.groups.split(' ').includes(key)}
function filter(){
  const query=search.value.trim().toLowerCase();
  for(const row of rows)row.hidden=!match(row,group)||!row.querySelector('b').textContent.toLowerCase().includes(query);
  document.querySelector('#count').textContent=rows.filter(row=>!row.hidden).length+' of '+rows.length+' workspaces';
  for(const button of filters)button.setAttribute('aria-pressed',String(group===button.value));
}
for(const button of filters){
  const n=rows.filter(row=>match(row,button.value)).length;
  button.hidden=!n&&button.value!=='all';
  button.textContent+=' · '+n;
  button.onclick=()=>{group=button.value;filter()};
}
search.oninput=filter;
const payout=document.querySelector('#payout'), expenses=document.querySelector('#expenses');
const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
function updateBalance(){
  const net=payout.valueAsNumber-expenses.valueAsNumber;
  document.querySelector('#balance').textContent=Number.isFinite(net)&&expenses.validity.valid&&payout.validity.valid?'Net cash flow · '+currency.format(net):'Enter both amounts.';
}
payout.oninput=expenses.oninput=updateBalance;
const range=document.querySelector('#range');
if(range)range.onchange=()=>{
  const cutoff=Number(range.value);
  for(const item of document.querySelectorAll('[data-age]'))item.hidden=Number(item.dataset.age)>=cutoff;
  for(const chart of document.querySelectorAll('.chart')){
    const visible=[...chart.querySelectorAll('i:not([hidden])')];
    const max=Math.max(1,...visible.map(bar=>Number(bar.dataset.value)));
    for(const bar of visible)bar.style.height=Math.max(1,100*Number(bar.dataset.value)/max)+'%';
    chart.querySelector('.axis small').textContent=visible[0]?.dataset.day??'No samples';
    chart.querySelector('.axis small:last-child').textContent=visible.at(-1)?.dataset.day??'';
  }
};
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
`;

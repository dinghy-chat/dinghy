// Keep the complete table when JavaScript is unavailable or the reader chooses all sizes.
const picker = document.querySelector("[data-team-size]");
const table = picker?.nextElementSibling?.querySelector("table");

if (table) {
  const select = picker.querySelector("select");
  const phone = matchMedia("(max-width: 640px)");

  function showPrices() {
    const column = select.selectedIndex;
    for (const row of table.rows) {
      // The product and the plan limits stay visible for every team size.
      for (let i = 1; i < row.cells.length - 1; i++) {
        row.cells[i].hidden = column !== 0 && i !== column;
      }
    }
  }

  function defaultSize() {
    select.value = phone.matches ? "3" : "0";
    showPrices();
  }

  select.addEventListener("change", () => {
    phone.removeEventListener("change", defaultSize);
    showPrices();
  });
  phone.addEventListener("change", defaultSize);
  defaultSize();
  picker.hidden = false;
}

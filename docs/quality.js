(async function () {
  "use strict";

  function themeColor(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  }

  let rangeDays = 90;
  let smoothDays = 28;
  let selectedRepo = "__all__";
  let raw = [];
  const tooltip = d3.select("#tooltip");

  function resolveColors() {
    return {
      defect: themeColor("--negative", "#f87171"),
      revert: themeColor("--chart-2", "#f5c842"),
    };
  }

  function parseDate(value) {
    return new Date(`${value}T00:00:00Z`);
  }

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function showTooltip(event, html) {
    const clientWidth = document.documentElement.clientWidth;
    // Measure at the natural width: in place, its width shrinks to the space left before the edge.
    tooltip.html(html).style("left", "0px").style("max-width", (clientWidth - 8) + "px")
      .style("opacity", 1).attr("aria-hidden", "false");
    // Flip to the cursor's left when the tooltip would run off the page.
    // Keep it inside the viewport on narrow screens, and above its bottom edge.
    const width = tooltip.node().offsetWidth;
    const height = tooltip.node().offsetHeight;
    const right = window.scrollX + clientWidth;
    const bottom = window.scrollY + document.documentElement.clientHeight;
    const left = event.pageX + 12 + width > right ? event.pageX - 12 - width : event.pageX + 12;
    tooltip
      .style("left", `${Math.max(window.scrollX + 4, Math.min(left, right - width - 4))}px`)
      .style("top", `${Math.max(window.scrollY + 4, Math.min(event.pageY - 12, bottom - height - 4))}px`);
  }

  function hideTooltip() {
    // Park it off-page: a hidden tooltip left in place can widen the page.
    tooltip.style("opacity", 0).style("left", "-9999px").attr("aria-hidden", "true");
  }

  try {
    raw = await d3.csv("quality.csv", d => ({
      date: d.date,
      repo: d.repo,
      merged: +d.merged_prs,
      defects: +d.defect_prs,
      fixes: +d.fix_prs,
      reverts: Math.max(+d.revert_prs || 0, +d.revert_commits || 0),
    }));
  } catch (error) {
    document.getElementById("hero").innerHTML = "<p>Quality data is temporarily unavailable.</p>";
    document.getElementById("chart-quality").innerHTML = "<p class='subtitle'>Run the daily collector to restore this dashboard.</p>";
    return;
  }

  function dailyRows() {
    const source = selectedRepo === "__all__" ? raw : raw.filter(d => d.repo === selectedRepo);
    const byDate = d3.rollup(source, rows => ({
      merged: d3.sum(rows, d => d.merged),
      defects: d3.sum(rows, d => d.defects),
      fixes: d3.sum(rows, d => d.fixes),
      reverts: d3.sum(rows, d => d.reverts),
    }), d => d.date);
    return Array.from(byDate, ([date, value]) => ({ date, ...value }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  function rangeRows(rows) {
    if (!rangeDays || !rows.length) return rows;
    const latest = parseDate(rows[rows.length - 1].date);
    const cutoff = d3.timeDay.offset(latest, -(rangeDays - 1));
    return rows.filter(row => parseDate(row.date) >= cutoff);
  }

  function rates(allRows, visibleRows) {
    return visibleRows.map(row => {
      const current = parseDate(row.date);
      const start = smoothDays > 0 ? d3.timeDay.offset(current, -(smoothDays - 1)) : current;
      const slice = smoothDays > 0
        ? allRows.filter(candidate => {
          const candidateDate = parseDate(candidate.date);
          return candidateDate >= start && candidateDate <= current;
        })
        : [row];
      const merged = d3.sum(slice, item => item.merged);
      return {
        ...row,
        defectRate: merged ? d3.sum(slice, item => item.defects) / merged : 0,
        revertRate: merged ? d3.sum(slice, item => item.reverts) / merged : 0,
      };
    });
  }

  function totals(rows) {
    const merged = d3.sum(rows, row => row.merged);
    const defects = d3.sum(rows, row => row.defects);
    const fixes = d3.sum(rows, row => row.fixes);
    const reverts = d3.sum(rows, row => row.reverts);
    return {
      merged,
      defects,
      fixes,
      reverts,
      defectRate: merged ? defects / merged : 0,
      revertRate: merged ? reverts / merged : 0,
    };
  }

  function calendarWindow(rows, latestDate, startOffset, endOffset) {
    const latest = parseDate(latestDate);
    const start = d3.timeDay.offset(latest, -startOffset);
    const finish = d3.timeDay.offset(latest, -endOffset);
    return rows.filter(row => {
      const date = parseDate(row.date);
      return date <= start && date >= finish;
    });
  }

  function renderHero(total, colors) {
    document.getElementById("hero").innerHTML = `
      <div class="stat"><div class="val">${total.merged}</div><div class="lbl">Merged PRs</div></div>
      <div class="stat"><div class="val" style="color:${colors.defect}">${(total.defectRate * 100).toFixed(1)}%</div><div class="lbl">Defect-labeled rate</div></div>
      <div class="stat"><div class="val" style="color:${colors.revert}">${(total.revertRate * 100).toFixed(1)}%</div><div class="lbl">Revert event rate</div></div>
      <div class="stat"><div class="val-sm">${total.defects} labeled · ${total.reverts} revert</div><div class="lbl">Quality signals</div></div>`;
  }

  function renderChart(rows, colors) {
    const container = d3.select("#chart-quality");
    container.selectAll("*").remove();
    if (!rows.length) {
      container.html("<p class='subtitle'>No data in range.</p>");
      return;
    }
    const width = Math.max(container.node().getBoundingClientRect().width || 900, 640);
    const height = 340;
    const margin = { top: 16, right: 20, bottom: 28, left: 50 };
    const innerWidth = width - margin.left - margin.right;
    const innerHeight = height - margin.top - margin.bottom;
    const svg = container.append("svg").attr("viewBox", `0 0 ${width} ${height}`);
    const group = svg.append("g").attr("transform", `translate(${margin.left},${margin.top})`);
    const x = d3.scaleTime().domain(d3.extent(rows, row => parseDate(row.date))).range([0, innerWidth]);
    const maxRate = Math.max(0.1, d3.max(rows, row => Math.max(row.defectRate, row.revertRate)) || 0.1);
    const y = d3.scaleLinear().domain([0, Math.ceil(maxRate * 100 / 5) * 5 / 100]).nice().range([innerHeight, 0]);

    group.append("g").attr("class", "grid")
      .call(d3.axisLeft(y).ticks(5).tickSize(-innerWidth).tickFormat(""));
    group.append("g").attr("class", "axis").attr("transform", `translate(0,${innerHeight})`)
      .call(d3.axisBottom(x).ticks(6).tickFormat(d3.timeFormat("%b %d")));
    group.append("g").attr("class", "axis")
      .call(d3.axisLeft(y).ticks(5).tickFormat(value => `${(value * 100).toFixed(0)}%`));

    const series = [
      ["defectRate", "Defect-labeled rate", colors.defect],
      ["revertRate", "Revert event rate", colors.revert],
    ];
    series.forEach(([key, label, color]) => {
      group.append("path").datum(rows).attr("fill", "none").attr("stroke", color)
        .attr("stroke-width", 2.5).attr("aria-label", label)
        .attr("d", d3.line().x(row => x(parseDate(row.date))).y(row => y(row[key])).curve(d3.curveMonotoneX));
    });
    const legend = container.append("div").attr("class", "chart-legend");
    series.forEach(([, label, color]) => {
      const item = legend.append("span").attr("class", "chart-legend-item");
      item.append("span").attr("class", "swatch").style("background", color);
      item.append("span").text(label);
    });

    const bisect = d3.bisector(row => parseDate(row.date)).center;
    const focus = group.append("g").style("display", "none");
    focus.append("line").attr("class", "chart-focus").attr("y1", 0).attr("y2", innerHeight);
    const overlay = group.append("rect").attr("width", innerWidth).attr("height", innerHeight)
      .attr("fill", "none").attr("pointer-events", "all");
    overlay.on("mouseenter", () => focus.style("display", null))
      .on("mousemove", event => {
        const [mouseX] = d3.pointer(event);
        const index = Math.max(0, Math.min(rows.length - 1, bisect(rows, x.invert(mouseX))));
        const row = rows[index];
        focus.attr("transform", `translate(${x(parseDate(row.date))},0)`);
        const html = `<strong>${esc(row.date)}</strong><br>`
          + `Defect-labeled: ${(row.defectRate * 100).toFixed(1)}%<br>`
          + `Revert events: ${(row.revertRate * 100).toFixed(1)}%<br>`
          + `Merged PRs: ${row.merged}`;
        showTooltip(event, html);
      })
      .on("mouseleave", () => { focus.style("display", "none"); hideTooltip(); });
  }

  function renderBreakdown(rows) {
    const latest = rows[rows.length - 1];
    if (!latest) return;
    const current = totals(calendarWindow(rows, latest.date, 0, 29));
    const previous = totals(calendarWindow(rows, latest.date, 30, 59));
    const format = (label, total) => `<div class="quality-row"><span>${label}</span>`
      + `<strong>${(total.defectRate * 100).toFixed(1)}%</strong>`
      + `<strong>${(total.revertRate * 100).toFixed(1)}%</strong>`
      + `<span>${total.merged}</span></div>`;
    document.getElementById("breakdown").innerHTML = format("Current 30 days", current) + format("Previous 30 days", previous);
  }

  function render() {
    const allRows = dailyRows();
    const visibleRows = rangeRows(allRows);
    const colors = resolveColors();
    renderHero(totals(visibleRows), colors);
    renderChart(rates(allRows, visibleRows), colors);
    renderBreakdown(allRows);
  }

  document.querySelectorAll(".range-btn").forEach(button => button.addEventListener("click", () => {
    document.querySelectorAll(".range-btn").forEach(item => item.classList.remove("active"));
    button.classList.add("active");
    rangeDays = +button.dataset.days;
    render();
  }));
  document.querySelectorAll(".smooth-btn").forEach(button => button.addEventListener("click", () => {
    document.querySelectorAll(".smooth-btn").forEach(item => item.classList.remove("active"));
    button.classList.add("active");
    smoothDays = +button.dataset.days;
    render();
  }));
  document.getElementById("repo-filter").addEventListener("change", event => {
    selectedRepo = event.target.value;
    render();
  });
  let renderedWidth = window.innerWidth;
  window.addEventListener("resize", () => {
    if (window.innerWidth === renderedWidth) return;  // height-only (mobile address bar)
    renderedWidth = window.innerWidth;
    hideTooltip();
    render();
  });
  render();
})();

// 30-day escaped-fix rate (docs/escaped-fixes.csv), weekly by the earlier PR's merge week.
(async function () {
  "use strict";

  function themeColor(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  }

  const pct = value => `${(value * 100).toFixed(1)}%`;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const tooltip = d3.select("#tooltip");

  function hideTooltip() {
    // Park it off-page: a hidden tooltip left in place can widen the page.
    tooltip.style("opacity", 0).style("left", "-9999px").attr("aria-hidden", "true");
  }

  function showTooltip(event, html) {
    const clientWidth = document.documentElement.clientWidth;
    // Measure at the natural width: in place, its width shrinks to the space left before the edge.
    tooltip.html(html).style("left", "0px").style("max-width", (clientWidth - 8) + "px")
      .style("opacity", 1).attr("aria-hidden", "false");
    // Flip to the cursor's left when the tooltip would run off the page,
    // and keep it inside the viewport on narrow screens and above its bottom edge.
    const width = tooltip.node().offsetWidth;
    const height = tooltip.node().offsetHeight;
    const right = window.scrollX + clientWidth;
    const bottom = window.scrollY + document.documentElement.clientHeight;
    const left = event.pageX + 12 + width > right ? event.pageX - 12 - width : event.pageX + 12;
    tooltip
      .style("left", `${Math.max(window.scrollX + 4, Math.min(left, right - width - 4))}px`)
      .style("top", `${Math.max(window.scrollY + 4, Math.min(event.pageY - 12, bottom - height - 4))}px`);
  }
  let selectedRepo = "__all__";
  let raw = [];

  // One message in place of the chart; the hero and type table are cleared so no stale numbers remain.
  function showStatus(message) {
    document.getElementById("escaped-hero").innerHTML = "";
    document.getElementById("escaped-types").innerHTML = "";
    document.getElementById("chart-escaped").innerHTML = `<p class='subtitle' role='status'>${esc(message)}</p>`;
  }

  try {
    raw = await d3.csv("escaped-fixes.csv", d => ({
      week: d.week,
      repo: d.repo,
      type: d.pr_type,
      merged: +d.merged_prs,
      escaped: +d.escaped_prs,
      severe: +d.severe_prs,
      unjudged: +d.unjudged_candidates,
    }));
  } catch (error) {
    showStatus("Escaped-fix data could not be loaded. Reload the page, or read docs/escaped-fixes.csv in the repository.");
    return;
  }

  function sum(rows) {
    const merged = d3.sum(rows, d => d.merged);
    const escaped = d3.sum(rows, d => d.escaped);
    return {
      merged,
      escaped,
      severe: d3.sum(rows, d => d.severe),
      unjudged: d3.sum(rows, d => d.unjudged),
      rate: merged ? escaped / merged : 0,
    };
  }

  function weeklyRange(points) {
    const [first, last] = d3.extent(points, d => d.date);
    const format = d3.utcFormat("%b %d, %Y");
    return `weeks of ${format(first)} to ${format(last)}`;
  }

  function weekly(rows) {
    return Array.from(d3.rollup(rows, sum, d => d.week), ([week, value]) => ({ week, date: new Date(`${week}T00:00:00Z`), ...value }))
      .sort((a, b) => a.date - b.date);
  }

  function renderStats(rows) {
    const total = sum(rows.filter(d => d.type === "all"));
    if (!total.merged) {
      // A rate over no merged PRs is not a measured 0%.
      document.getElementById("escaped-hero").innerHTML = `
      <div class="stat"><div class="val">No data</div><div class="lbl">Escaped-fix rate (no closed weeks yet)</div></div>`;
      return;
    }
    document.getElementById("escaped-hero").innerHTML = `
      <div class="stat"><div class="val" style="color:${themeColor("--negative", "#f87171")}">${pct(total.rate)}</div><div class="lbl">Escaped-fix rate (all closed weeks)</div></div>
      <div class="stat"><div class="val">${total.escaped}</div><div class="lbl">PRs fixed within 30 days</div></div>
      <div class="stat"><div class="val">${total.severe}</div><div class="lbl">Severe</div></div>
      <div class="stat"><div class="val-sm">${total.unjudged} unjudged or unknown · ${total.merged} merged</div><div class="lbl">Coverage</div></div>`;
  }

  function renderChart(rows) {
    const container = d3.select("#chart-escaped");
    container.selectAll("*").remove();
    const all = rows.filter(d => d.type === "all");
    const series = (selectedRepo === "__all__"
      ? [["All repos", all, themeColor("--accent", "#c4ff0e"), null],
        ["fullsend", all.filter(d => d.repo === "fullsend"), themeColor("--chart-1", "#5cb3ff"), "7 4"],
        ["agents", all.filter(d => d.repo === "agents"), themeColor("--chart-3", "#ff8f5c"), "2 3"]]
      : [[selectedRepo, all, themeColor("--chart-1", "#5cb3ff"), null]])
      .map(([label, items, stroke, dash]) => [label, weekly(items), stroke, dash]);
    const points = series.flatMap(([, items]) => items);
    if (!points.length) {
      container.html("<p class='subtitle' role='status'>No closed weeks yet.</p>");
      return;
    }
    const width = Math.max(container.node().getBoundingClientRect().width || 900, 640);
    const height = 320;
    const margin = { top: 16, right: 20, bottom: 28, left: 50 };
    const innerWidth = width - margin.left - margin.right;
    const innerHeight = height - margin.top - margin.bottom;
    // Weekly values are in the hover tooltip and the table below; the label gives the period's rate per series.
    const summary = series.map(([label, items]) => `${label} ${pct(sum(items).rate)}`).join(", ");
    const svg = container.append("svg").attr("viewBox", `0 0 ${width} ${height}`).attr("role", "img")
      .attr("aria-label", `Weekly escaped-fix rate, ${weeklyRange(points)}. Over the period: ${summary}.`);
    const group = svg.append("g").attr("transform", `translate(${margin.left},${margin.top})`);
    const x = d3.scaleTime().domain(d3.extent(points, d => d.date)).range([0, innerWidth]);
    const y = d3.scaleLinear().domain([0, Math.max(0.1, d3.max(points, d => d.rate))]).nice().range([innerHeight, 0]);

    group.append("g").attr("class", "grid").call(d3.axisLeft(y).ticks(5).tickSize(-innerWidth).tickFormat(""));
    group.append("g").attr("class", "axis").attr("transform", `translate(0,${innerHeight})`)
      .call(d3.axisBottom(x).ticks(6).tickFormat(d3.timeFormat("%b %d")));
    group.append("g").attr("class", "axis").call(d3.axisLeft(y).ticks(5).tickFormat(value => `${(value * 100).toFixed(0)}%`));

    series.forEach(([label, items, stroke, dash]) => {
      group.append("path").datum(items).attr("fill", "none").attr("stroke", stroke).attr("stroke-width", 2.5)
        .attr("stroke-dasharray", dash)
        .attr("aria-label", label)
        .attr("d", d3.line().x(d => x(d.date)).y(d => y(d.rate)).curve(d3.curveMonotoneX));
      group.selectAll(null).data(items).enter().append("circle")
        .attr("cx", d => x(d.date)).attr("cy", d => y(d.rate)).attr("r", 4).attr("fill", stroke);
    });

    // Hover anywhere: a guide line snaps to the nearest week and the tooltip lists every series.
    const weeks = Array.from(d3.group(points, d => d.week).values(), rows => rows[0]);
    const byWeek = new Map(series.flatMap(([label, items]) => items.map(d => [`${d.week}|${label}`, d])));
    const guide = group.append("line").attr("class", "chart-focus")
      .attr("y1", 0).attr("y2", innerHeight).style("display", "none");
    group.append("rect").attr("width", innerWidth).attr("height", innerHeight)
      .attr("fill", "none").attr("pointer-events", "all")
      .on("mousemove", event => {
        const at = x.invert(d3.pointer(event)[0]);
        const week = d3.least(weeks, d => Math.abs(d.date - at));
        guide.attr("x1", x(week.date)).attr("x2", x(week.date)).style("display", null);
        const lines = series
          .map(([label]) => [label, byWeek.get(`${week.week}|${label}`)])
          .filter(([, d]) => d)
          .map(([label, d]) => `${esc(label)}: ${pct(d.rate)} (${d.escaped} of ${d.merged} merged, ${d.severe} severe`
            + `${d.unjudged ? `, ${d.unjudged} unjudged or unknown` : ""})`);
        showTooltip(event, `<strong>Week of ${esc(week.week)}</strong><br>${lines.join("<br>")}`);
      })
      .on("mouseleave", () => { guide.style("display", "none"); hideTooltip(); });

    const legend = container.append("div").attr("class", "chart-legend");
    series.forEach(([label, , stroke, dash]) => {
      const item = legend.append("span").attr("class", "chart-legend-item");
      // The swatch repeats the line's dash pattern, so series differ by more than colour.
      item.append("svg").attr("width", 22).attr("height", 8).attr("aria-hidden", "true")
        .append("line").attr("x1", 0).attr("x2", 22).attr("y1", 4).attr("y2", 4)
        .attr("stroke", stroke).attr("stroke-width", 2.5).attr("stroke-dasharray", dash);
      item.append("span").text(label);
    });

    // The same weekly values as the hover tooltip, for keyboard, touch and screen-reader users.
    const table = container.append("details").attr("class", "details-panel");
    table.append("summary").text("Weekly values");
    const head = table.append("table").append("thead").append("tr");
    ["Week", "Series", "Rate", "Escaped", "Merged", "Severe", "Unjudged or unknown"].forEach(h => head.append("th").text(h));
    const body = table.select("table").append("tbody");
    weeks.forEach(week => series.forEach(([label]) => {
      const d = byWeek.get(`${week.week}|${label}`);
      if (!d) return;
      const row = body.append("tr");
      [week.week, label, pct(d.rate), d.escaped, d.merged, d.severe, d.unjudged].forEach(v => row.append("td").text(v));
    }));
  }

  function renderTypes(rows) {
    const byType = d3.rollup(rows.filter(d => d.type !== "all"), sum, d => d.type);
    if (!byType.size) {
      document.getElementById("escaped-types").innerHTML = "<div class='quality-row'><span>No closed weeks yet</span></div>";
      return;
    }
    document.getElementById("escaped-types").innerHTML = Array.from(byType)
      .sort((a, b) => b[1].merged - a[1].merged)
      .map(([type, t]) => `<div class="quality-row"><span>${esc(type)}</span><strong>${pct(t.rate)}</strong>`
        + `<strong>${t.escaped} (${t.severe} severe)</strong><span>${t.merged}</span></div>`)
      .join("");
  }

  function render() {
    const rows = selectedRepo === "__all__" ? raw : raw.filter(d => d.repo === selectedRepo);
    renderStats(rows);
    renderChart(rows);
    renderTypes(rows);
  }

  document.getElementById("repo-filter").addEventListener("change", event => {
    selectedRepo = event.target.value;
    render();
  });
  let renderedWidth = window.innerWidth;
  window.addEventListener("resize", () => {
    if (window.innerWidth === renderedWidth) return;  // height-only (mobile address bar)
    renderedWidth = window.innerWidth;
    hideTooltip();
    render();
  });
  render();
})();

// Fix likelihood by band (docs/fix-likelihood.csv, docs/fix-likelihood-check.csv).
(async function () {
  "use strict";

  const pct = value => `${(value * 100).toFixed(1)}%`;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const bandsEl = document.getElementById("likelihood-bands");
  const checkEl = document.getElementById("likelihood-check");
  const order = ["higher", "middle", "lower", "unable_to_assess"];
  let rows = [];
  let checks = [];
  let selectedRepo = "__all__";

  try {
    [rows, checks] = await Promise.all([
      d3.csv("fix-likelihood.csv", d => ({ week: d.week, repo: d.repo, band: d.band, merged: +d.merged_prs, fixed: +d.fixed_prs,
        unjudged: +d.unjudged_candidates, smallUpTo: d.small_up_to, middleUpTo: d.middle_up_to })),
      d3.csv("fix-likelihood-check.csv"),
    ]);
  } catch (error) {
    bandsEl.innerHTML = "<div class='quality-row'><span>Fix-likelihood data could not be loaded. Reload the page; "
      + "if it is still missing, check the latest run of the daily collect workflow.</span></div>";
    return;
  }

  // One line per repo and period: a repo with many PRs must not hide one the bands cannot be judged on.
  function checkLine(check) {
    const scope = check.period.startsWith("since_")
      ? `${check.repo}, PRs merged since ${check.period.slice(6)} (new to the rule)`
      : `${check.repo}, all closed weeks`;
    if (check.auc === "too_few_fixes") {
      return `${scope}: too few fixed PRs to judge the bands yet (${check.fixed_prs} of ${check.checked_prs} PRs; 20 needed).`;
    }
    return `${scope}: AUC ${(+check.auc).toFixed(2)}, and the riskiest 30% of PRs held `
      + `${pct(+check.fixed_in_riskiest_30pct)} of the ${check.fixed_prs} fixed PRs.`;
  }

  function sizeLine(repo) {
    const latest = d3.greatest(rows.filter(d => d.repo === repo && d.smallUpTo !== ""), d => d.week);
    return latest
      ? `${repo}, sizes in the latest closed week: small is up to ${latest.smallUpTo} changed lines, big is more than ${latest.middleUpTo}.`
      : null;
  }

  function render() {
    const visible = selectedRepo === "__all__" ? rows : rows.filter(d => d.repo === selectedRepo);
    const byBand = d3.rollup(visible, v => ({ merged: d3.sum(v, d => d.merged), fixed: d3.sum(v, d => d.fixed) }), d => d.band);
    bandsEl.innerHTML = byBand.size
      ? order.filter(band => byBand.has(band)).map(band => {
        const t = byBand.get(band);
        return `<div class="quality-row"><span>${esc(band.replace(/_/g, " "))}</span><strong>${pct(t.merged ? t.fixed / t.merged : 0)}</strong>`
          + `<strong>${t.fixed}</strong><span>${t.merged}</span></div>`;
      }).join("")
      : "<div class='quality-row'><span>No closed weeks yet</span></div>";
    const repos = selectedRepo === "__all__" ? [...new Set(checks.map(d => d.repo))] : [selectedRepo];
    const lines = repos.flatMap(repo => [...checks.filter(d => d.repo === repo).map(checkLine), sizeLine(repo)]).filter(Boolean);
    const open = d3.sum(visible, d => d.unjudged);
    if (open) lines.push(`${open} possible fixes have no verdict yet, so these rates can still rise.`);
    checkEl.innerHTML = lines.map(esc).join("<br>");
  }

  document.getElementById("repo-filter").addEventListener("change", event => {
    selectedRepo = event.target.value;
    render();
  });
  render();
})();

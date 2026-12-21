(async function () {
  "use strict";

  // --- Chart helpers ---
  const margin = { top: 20, right: 30, bottom: 30, left: 50 };
  const tooltip = d3.select("#tooltip");

  function chartDimensions(container) {
    const width = container.node().getBoundingClientRect().width;
    const height = 260;
    return {
      width, height,
      innerW: width - margin.left - margin.right,
      innerH: height - margin.top - margin.bottom,
    };
  }

  function createSvg(container, dims) {
    container.select("svg").remove();
    return container.append("svg")
      .attr("viewBox", `0 0 ${dims.width} ${dims.height}`)
      .append("g")
      .attr("transform", `translate(${margin.left},${margin.top})`);
  }

  function xTimeScale(daily, innerW) {
    return d3.scaleTime()
      .domain(d3.extent(daily, d => new Date(d.date)))
      .range([0, innerW]);
  }

  function drawXAxis(g, scale, innerH) {
    g.append("g")
      .attr("class", "axis")
      .attr("transform", `translate(0,${innerH})`)
      .call(d3.axisBottom(scale).ticks(6).tickFormat(d3.timeFormat("%b %d")));
  }

  function yScale(domain) {
    if (useLogScale && domain[1] > 1) {
      return d3.scaleLog().domain([Math.max(domain[0], 0.5), domain[1]]).range([0, 0]).clamp(true);
    }
    return d3.scaleLinear().domain(domain).range([0, 0]);
  }

  function drawYAxis(g, scale) {
    const axis = d3.axisLeft(scale);
    if (useLogScale) {
      axis.ticks(5, "~s");
    } else {
      axis.ticks(5);
    }
    g.append("g")
      .attr("class", "axis")
      .call(axis);
  }

  function drawGrid(g, scale, innerW) {
    g.append("g")
      .attr("class", "grid")
      .call(d3.axisLeft(scale).ticks(5).tickSize(-innerW).tickFormat(""));
  }

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function showTooltip(event, html) {
    const clientWidth = document.documentElement.clientWidth;
    // html is null when only the position changes: the tooltip is a status
    // region, and rewriting it would announce the same text again.
    if (html != null) tooltip.html(html);
    // Measure at the natural width: in place, its width shrinks to the space left before the edge.
    tooltip.style("left", "0px").style("max-width", (clientWidth - 8) + "px")
      .style("opacity", 1).attr("aria-hidden", "false");
    // Flip to the cursor's left when the tooltip would run off the page.
    // Keep it inside the viewport on narrow screens, and above its bottom edge.
    const width = tooltip.node().offsetWidth;
    const height = tooltip.node().offsetHeight;
    const right = window.scrollX + clientWidth;
    const bottom = window.scrollY + document.documentElement.clientHeight;
    const left = event.pageX + 12 + width > right ? event.pageX - 12 - width : event.pageX + 12;
    tooltip
      .style("left", Math.max(window.scrollX + 4, Math.min(left, right - width - 4)) + "px")
      .style("top", Math.max(window.scrollY + 4, Math.min(event.pageY - 12, bottom - height - 4)) + "px");
  }

  function hideTooltip() {
    // Park it off-page: a hidden tooltip left in place can widen the page.
    tooltip.style("opacity", 0).style("left", "-9999px").attr("aria-hidden", "true");
  }

  function doraLine(g, y, value, label, color, innerW) {
    if (value > y.domain()[1]) return;
    g.append("line")
      .attr("class", "dora-line")
      .attr("x1", 0).attr("x2", innerW)
      .attr("y1", y(value)).attr("y2", y(value))
      .attr("stroke", color);
    g.append("text")
      .attr("class", "dora-label")
      .attr("x", innerW - 4).attr("y", y(value) - 4)
      .attr("text-anchor", "end")
      .attr("fill", color)
      .text(label);
  }

  // --- State ---
  let allData = [];
  let rangeDays = 30;
  let selectedRepo = "__all__";
  let hideWeekends = true;
  let useLogScale = false;
  let smoothDays = 0;
  const focusedSeries = {};

  function isFocused(chartId, seriesName) {
    const f = focusedSeries[chartId];
    return !f || f === seriesName;
  }

  function seriesOpacity(chartId, seriesName) {
    return isFocused(chartId, seriesName) ? 1 : 0.08;
  }

  function toggleFocus(chartId, seriesName) {
    focusedSeries[chartId] = focusedSeries[chartId] === seriesName ? null : seriesName;
    render();
    // render() replaced the legend buttons; keep keyboard focus on the one pressed.
    const buttons = document.querySelectorAll(`.chart-legend[data-chart="${chartId}"] button`);
    const pressed = [...buttons].find(b => b.dataset.series === seriesName);
    if (pressed) pressed.focus();
  }

  function makeLegend(g, chartId, items) {
    const container = d3.select(g.node().ownerSVGElement.parentNode);
    container.select(".chart-legend").remove();
    // The focused series can drop out when the range or repo changes: clear it and redraw.
    if (focusedSeries[chartId] && !items.some(item => item.name === focusedSeries[chartId])) {
      focusedSeries[chartId] = null;
      queueMicrotask(render);
    }
    // Name the group after the chart: several charts have "Opened" and "Closed" buttons.
    const title = container.node().closest(".chart-section")?.querySelector("h2")?.textContent;
    const legend = container.append("div").attr("class", "chart-legend").attr("data-chart", chartId)
      .attr("role", "group").attr("aria-label", title ? `${title} series` : null);
    items.forEach(item => {
      const button = legend.append("button")
        .attr("type", "button")
        .attr("data-series", item.name)
        .attr("class", "chart-legend-item")
        .classed("dimmed", !isFocused(chartId, item.name))
        .attr("aria-pressed", focusedSeries[chartId] === item.name)
        .on("click", () => toggleFocus(chartId, item.name));
      const swatch = button.append("span").attr("class", "swatch");
      if (item.dash) swatch.classed("dash", true).style("border-color", item.color);
      else swatch.classed("dot", !!item.dot).style("background", item.color);
      button.append("span").text(item.label);
    });
  }

  const num = v => Number.isInteger(v) ? v : v.toFixed(1);

  // Hover anywhere on a chart: a guide line snaps to the nearest day that has
  // a value for a shown series, and the tooltip lists those values. With
  // drill, a click opens that day in details.html; on touch, the first tap on
  // a day shows its values and a second tap on it opens the day.
  function addCrosshair(g, dims, x, chartId, days, series, drill) {
    const shown = series.filter(s => isFocused(chartId, s.name));
    const hoverDays = days.filter(day => shown.some(s => s.text(day) != null));
    const nearest = event => {
      const at = x.invert(d3.pointer(event)[0]);
      return d3.least(hoverDays, day => Math.abs(new Date(day) - at));
    };
    const guide = g.append("line").attr("class", "chart-focus")
      .attr("y1", 0).attr("y2", dims.innerH).style("display", "none");
    let shownDay = null;
    let openOnClick = true;
    const hide = () => { shownDay = null; guide.style("display", "none"); hideTooltip(); };
    g.append("rect")
      .attr("width", dims.innerW).attr("height", dims.innerH)
      .attr("fill", "none").attr("pointer-events", "all")
      .style("cursor", drill ? "pointer" : null)
      .on("mousemove", event => {
        const day = nearest(event);
        if (day === undefined) return;
        if (day === shownDay) return showTooltip(event, null);
        shownDay = day;
        const lines = shown
          .map(s => [s.color, s.text(day)])
          .filter(([, text]) => text != null)
          .map(([color, text]) => `<span class="tooltip-swatch" style="background:${color}"></span>${esc(text)}`);
        guide.attr("x1", x(new Date(day))).attr("x2", x(new Date(day))).style("display", null);
        showTooltip(event, `<strong>${esc(day)}</strong><br>${lines.join("<br>")}`);
      })
      // A finger leaves as it lifts, so touch hides the values only on a tap
      // elsewhere, which sends just a mouseleave. After a tap here, Chrome also
      // sends a mouseleave for a mouse resting elsewhere that was never on the
      // chart: skip it, or the day is forgotten and a second tap cannot open it.
      .on("pointerleave", event => { if (event.pointerType !== "touch") hide(); })
      .on("mouseleave", event => { if (event.sourceCapabilities?.firesTouchEvents !== false) hide(); })
      // A tap sends its mousemove only after pointerdown, so the day is already
      // showing at pointerdown only when this is a second tap on it.
      .on("pointerdown", drill ? event => {
        openOnClick = event.pointerType === "mouse" || nearest(event) === shownDay;
      } : null)
      .on("click", drill ? event => {
        if (openOnClick) window.location.href = "details.html?date=" + nearest(event);
      } : null);
  }

  // --- Load CSV ---
  const raw = await d3.csv("metrics.csv", d => ({
    date: d.date,
    repo: d.repo,
    prs_opened: +d.prs_opened,
    prs_merged: +d.prs_merged,
    prs_closed: +d.prs_closed,
    issues_opened: +d.issues_opened,
    issues_closed: +d.issues_closed,
    releases: +d.releases,
    pr_lead_time_median_hours: +d.pr_lead_time_median_hours,
    prs_open: +d.prs_open || 0,
  }));
  allData = raw;

  // --- Load rework CSVs ---
  let reworkData = [];
  let reworkDetails = [];
  try {
    reworkData = await d3.csv("rework.csv", d => ({
      date: d.date,
      bot: d.bot,
      items_touched: +d.items_touched,
      items_reworked: +d.items_reworked,
      rework_rate: +d.rework_rate,
    }));
  } catch (e) { /* rework.csv may not exist yet */ }
  try {
    reworkDetails = await d3.csv("rework-details.csv", d => ({
      datetime: d.datetime,
      bot: d.bot,
      repo: d.repo,
      item: +d.item,
      url: d.url,
    }));
  } catch (e) { /* rework-details.csv may not exist yet */ }

  // --- Load failure CSV ---
  let failureData = [];
  try {
    failureData = await d3.csv("failures.csv", d => ({
      date: d.date,
      workflow: d.workflow,
      runs: +d.runs,
      failures: +d.failures,
      failure_rate: +d.failure_rate,
    }));
  } catch (e) { /* failures.csv may not exist yet */ }

  // --- Load community CSV ---
  let communityData = [];
  try {
    communityData = await d3.csv("community.csv", d => ({
      date: d.date,
      repo: d.repo,
      issues_opened_external: +d.issues_opened_external,
      issues_closed_via_pr_external: +d.issues_closed_via_pr_external,
      issues_closed_other_external: +d.issues_closed_other_external,
      prs_opened_core: +d.prs_opened_core,
      pr_reviews_external: +d.pr_reviews_external,
    }));
  } catch (e) { /* community.csv may not exist yet */ }

  // --- Load rework config ---
  let ignoreBots = [];
  try {
    const config = await d3.json("rework-config.json");
    ignoreBots = config.ignoreBots || [];
  } catch (e) { /* config may not exist yet */ }

  // --- Load holidays ---
  let holidayDates = new Set();
  try {
    const text = await d3.text("holidays.yaml");
    for (const line of text.split("\n")) {
      const m = line.match(/^\s+(\d{4}-\d{2}-\d{2}):/);
      if (m) holidayDates.add(m[1]);
    }
  } catch (e) { /* holidays.yaml may not exist yet */ }

  function isNonWorkDay(dateStr) {
    if (holidayDates.has(dateStr)) return true;
    const day = new Date(dateStr + "T00:00:00").getDay();
    return day === 0 || day === 6;
  }

  // --- Bot color scale ---
  const botColors = d3.scaleOrdinal(d3.schemeTableau10);

  // --- Populate repo filter ---
  const repos = [...new Set(raw.map(d => d.repo))].sort();
  const repoSelect = d3.select("#repo-filter");
  repos.forEach(r => repoSelect.append("option").attr("value", r).text(r));

  // --- Controls ---
  d3.selectAll(".range-btn").on("click", function () {
    d3.selectAll(".range-btn").classed("active", false);
    d3.select(this).classed("active", true);
    rangeDays = +this.dataset.days;
    render();
  });
  repoSelect.on("change", function () {
    selectedRepo = this.value;
    render();
  });
  d3.select("#weekends-toggle").property("checked", !hideWeekends).on("change", function () {
    hideWeekends = !this.checked;
    render();
  });
  d3.select("#log-toggle").property("checked", useLogScale).on("change", function () {
    useLogScale = this.checked;
    render();
  });
  d3.selectAll(".smooth-btn").on("click", function () {
    d3.selectAll(".smooth-btn").classed("active", false);
    d3.select(this).classed("active", true);
    smoothDays = +this.dataset.days;
    render();
  });

  // --- Helpers ---
  function filterData() {
    let data = allData;
    if (selectedRepo !== "__all__") {
      data = data.filter(d => d.repo === selectedRepo);
    }
    if (rangeDays > 0) {
      const cutoff = d3.timeDay.offset(new Date(), -rangeDays);
      const cutoffStr = d3.timeFormat("%Y-%m-%d")(cutoff);
      data = data.filter(d => d.date >= cutoffStr);
    }
    if (hideWeekends) {
      data = data.filter(d => !isNonWorkDay(d.date));
    }
    return data;
  }

  function filterReworkData() {
    // Remove ignored bots and the pre-computed aggregate (we'll recompute it).
    let data = reworkData.filter(d => d.bot !== "__aggregate__" && !ignoreBots.includes(d.bot));
    if (rangeDays > 0) {
      const cutoff = d3.timeDay.offset(new Date(), -rangeDays);
      const cutoffStr = d3.timeFormat("%Y-%m-%d")(cutoff);
      data = data.filter(d => d.date >= cutoffStr);
    }
    if (hideWeekends) {
      data = data.filter(d => !isNonWorkDay(d.date));
    }
    // Recompute aggregate from visible bots only.
    const byDate = d3.rollup(data, rows => ({
      items_touched: d3.sum(rows, d => d.items_touched),
      items_reworked: d3.sum(rows, d => d.items_reworked),
    }), d => d.date);
    const aggRows = Array.from(byDate, ([date, v]) => ({
      date,
      bot: "__aggregate__",
      items_touched: v.items_touched,
      items_reworked: v.items_reworked,
      rework_rate: v.items_touched > 0 ? v.items_reworked / v.items_touched : NaN,
    }));
    let result = [...data, ...aggRows];
    if (smoothDays > 0) result = smoothReworkData(result, smoothDays);
    return result;
  }

  function smoothReworkData(data, window) {
    const bots = [...new Set(data.map(d => d.bot))];
    const smoothed = [];
    bots.forEach(bot => {
      const botData = data.filter(d => d.bot === bot).sort((a, b) => a.date.localeCompare(b.date));
      botData.forEach((d, i) => {
        const windowStart = Math.max(0, i - window + 1);
        const slice = botData.slice(windowStart, i + 1);
        const avgTouched = d3.mean(slice, s => s.items_touched);
        const avgReworked = d3.mean(slice, s => s.items_reworked);
        smoothed.push({
          ...d,
          items_touched: Math.round(avgTouched),
          items_reworked: Math.round(avgReworked),
          rework_rate: avgTouched > 0 ? avgReworked / avgTouched : NaN,
        });
      });
    });
    return smoothed;
  }

  function filterFailureData() {
    let data = failureData.slice();
    if (rangeDays > 0) {
      const cutoff = d3.timeDay.offset(new Date(), -rangeDays);
      const cutoffStr = d3.timeFormat("%Y-%m-%d")(cutoff);
      data = data.filter(d => d.date >= cutoffStr);
    }
    if (hideWeekends) {
      data = data.filter(d => !isNonWorkDay(d.date));
    }
    if (smoothDays > 0) data = smoothFailureData(data, smoothDays);
    return data;
  }

  function smoothFailureData(data, window) {
    const workflows = [...new Set(data.map(d => d.workflow))];
    const smoothed = [];
    workflows.forEach(wf => {
      const wfData = data.filter(d => d.workflow === wf).sort((a, b) => a.date.localeCompare(b.date));
      wfData.forEach((d, i) => {
        const start = Math.max(0, i - window + 1);
        const slice = wfData.slice(start, i + 1);
        const avgRuns = d3.mean(slice, s => s.runs);
        const avgFails = d3.mean(slice, s => s.failures);
        smoothed.push({
          ...d,
          runs: Math.round(avgRuns),
          failures: Math.round(avgFails),
          failure_rate: avgRuns > 0 ? avgFails / avgRuns : NaN,
        });
      });
    });
    return smoothed;
  }

  function filterCommunityData() {
    let data = communityData;
    if (selectedRepo !== "__all__") {
      data = data.filter(d => d.repo === selectedRepo);
    }
    if (rangeDays > 0) {
      const cutoff = d3.timeDay.offset(new Date(), -rangeDays);
      const cutoffStr = d3.timeFormat("%Y-%m-%d")(cutoff);
      data = data.filter(d => d.date >= cutoffStr);
    }
    if (hideWeekends) {
      data = data.filter(d => !isNonWorkDay(d.date));
    }
    const byDate = d3.rollup(data, rows => ({
      issues_opened_external: d3.sum(rows, d => d.issues_opened_external),
      issues_closed_via_pr_external: d3.sum(rows, d => d.issues_closed_via_pr_external),
      issues_closed_other_external: d3.sum(rows, d => d.issues_closed_other_external),
      prs_opened_core: d3.sum(rows, d => d.prs_opened_core),
      pr_reviews_external: d3.sum(rows, d => d.pr_reviews_external),
    }), d => d.date);

    const daily = Array.from(byDate, ([date, vals]) => ({ date, ...vals }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return smoothDaily(daily, smoothDays, [
      "issues_opened_external", "issues_closed_via_pr_external", "issues_closed_other_external",
      "prs_opened_core", "pr_reviews_external",
    ]);
  }

  function smoothDaily(daily, window, keys) {
    if (window <= 0 || daily.length === 0) return daily;
    return daily.map((d, i) => {
      const start = Math.max(0, i - window + 1);
      const slice = daily.slice(start, i + 1);
      const smoothed = { ...d };
      keys.forEach(k => {
        smoothed[k] = d3.mean(slice, s => s[k]);
      });
      return smoothed;
    });
  }

  function aggregateByDate(data) {
    const byDate = d3.rollup(data, rows => ({
      prs_opened: d3.sum(rows, d => d.prs_opened),
      prs_merged: d3.sum(rows, d => d.prs_merged),
      prs_closed: d3.sum(rows, d => d.prs_closed),
      issues_opened: d3.sum(rows, d => d.issues_opened),
      issues_closed: d3.sum(rows, d => d.issues_closed),
      releases: d3.sum(rows, d => d.releases),
      pr_lead_time_median_hours: d3.median(rows.filter(r => r.pr_lead_time_median_hours > 0), d => d.pr_lead_time_median_hours) || 0,
      prs_open: d3.sum(rows, d => d.prs_open),
    }), d => d.date);

    const daily = Array.from(byDate, ([date, vals]) => ({ date, ...vals }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return smoothDaily(daily, smoothDays, [
      "prs_opened", "prs_merged", "prs_closed",
      "issues_opened", "issues_closed",
      "pr_lead_time_median_hours",
      "prs_open",
    ]);
  }

  // --- Summary Cards ---
  function renderSummaryCards(daily) {
    const container = d3.select("#summary-cards");
    container.html("");

    if (daily.length === 0) return;

    const today = new Date();
    const weekAgo = d3.timeDay.offset(today, -7);
    const twoWeeksAgo = d3.timeDay.offset(today, -14);
    const weekAgoStr = d3.timeFormat("%Y-%m-%d")(weekAgo);
    const twoWeeksAgoStr = d3.timeFormat("%Y-%m-%d")(twoWeeksAgo);
    const fmt = d3.timeFormat("%b %d");

    // Update heading to show the actual date range.
    d3.select("#weekly").text(
      `Last 7 days (${fmt(weekAgo)} – ${fmt(today)}) vs previous 7 days`
    );

    const thisWeek = daily.filter(d => d.date >= weekAgoStr);
    const lastWeek = daily.filter(d => d.date >= twoWeeksAgoStr && d.date < weekAgoStr);

    const metrics = [
      { label: "PRs Merged", key: "prs_merged", agg: d3.sum },
      { label: "PRs Opened", key: "prs_opened", agg: d3.sum },
      { label: "Lead Time (h)", key: "pr_lead_time_median_hours", agg: arr => d3.median(arr) || 0, invert: true },
      { label: "Issues Opened", key: "issues_opened", agg: d3.sum },
      { label: "Issues Closed", key: "issues_closed", agg: d3.sum },
      { label: "Releases", key: "releases", agg: d3.sum },
      { label: "Open PRs", key: "prs_open", agg: arr => arr.length > 0 ? arr[arr.length - 1] : 0, invert: true },
    ];

    metrics.forEach(m => {
      const curr = m.agg(thisWeek.map(d => d[m.key]));
      const prev = m.agg(lastWeek.map(d => d[m.key]));
      const delta = prev > 0 ? ((curr - prev) / prev * 100) : 0;
      const isPositive = m.invert ? delta <= 0 : delta >= 0;

      const card = container.append("div").attr("class", "card");
      card.append("div").attr("class", "label").text(m.label);
      card.append("div").attr("class", "value").text(
        m.key === "pr_lead_time_median_hours" ? curr.toFixed(1) : Math.round(curr)
      );
      if (prev > 0) {
        card.append("div")
          .attr("class", `delta ${isPositive ? "positive" : "negative"}`)
          .text(`${delta >= 0 ? "+" : ""}${delta.toFixed(0)}% vs prev 7d`);
      }
    });

    // Rework rate summary cards — aggregate + per-bot.
    const rData = filterReworkData();
    const rThisWeek = rData.filter(d => d.date >= weekAgoStr);
    const rLastWeek = rData.filter(d => d.date >= twoWeeksAgoStr && d.date < weekAgoStr);

    // Aggregate rework card.
    const aggThisWeek = rThisWeek.filter(d => d.bot === "__aggregate__");
    const aggLastWeek = rLastWeek.filter(d => d.bot === "__aggregate__");
    if (aggThisWeek.length > 0) {
      const currRate = d3.mean(aggThisWeek, d => d.rework_rate) || 0;
      const prevRate = d3.mean(aggLastWeek, d => d.rework_rate) || 0;
      const ppDelta = (currRate - prevRate) * 100;
      const isPositive = ppDelta <= 0;

      const card = container.append("div").attr("class", "card");
      card.append("div").attr("class", "label").text("Rework Rate");
      card.append("div").attr("class", "value").text((currRate * 100).toFixed(1) + "%");
      if (aggLastWeek.length > 0) {
        card.append("div")
          .attr("class", `delta ${isPositive ? "positive" : "negative"}`)
          .text(`${ppDelta >= 0 ? "+" : ""}${ppDelta.toFixed(1)}pp vs prev 7d`);
      }
    }

    // Per-bot rework cards (skip aggregate, skip bots with no this-week data).
    const botNames = [...new Set(rThisWeek.filter(d => d.bot !== "__aggregate__").map(d => d.bot))].sort();
    botNames.forEach(bot => {
      const botThis = rThisWeek.filter(d => d.bot === bot);
      const botLast = rLastWeek.filter(d => d.bot === bot);
      if (botThis.length === 0) return;

      const currRate = d3.mean(botThis, d => d.rework_rate) || 0;
      const prevRate = d3.mean(botLast, d => d.rework_rate) || 0;
      const ppDelta = (currRate - prevRate) * 100;
      const isPositive = ppDelta <= 0;

      // Shorten bot name for display: "fullsend-ai-coder[bot]" → "coder"
      const shortName = bot.replace(/^fullsend-ai-/, "").replace(/\[bot\]$/, "");

      const card = container.append("div").attr("class", "card");
      card.append("div").attr("class", "label").text(`${shortName} rework`);
      card.append("div").attr("class", "value").text((currRate * 100).toFixed(1) + "%");
      if (botLast.length > 0) {
        card.append("div")
          .attr("class", `delta ${isPositive ? "positive" : "negative"}`)
          .text(`${ppDelta >= 0 ? "+" : ""}${ppDelta.toFixed(1)}pp vs prev 7d`);
      }
    });

    // Per-workflow failure rate cards.
    const fData = failureData.slice(); // unfiltered by range — use raw 7d windows
    const fThisWeek = fData.filter(d => d.date >= weekAgoStr);
    const fLastWeek = fData.filter(d => d.date >= twoWeeksAgoStr && d.date < weekAgoStr);

    const wfNames = [...new Set(fThisWeek.map(d => d.workflow))].sort();
    wfNames.forEach(wf => {
      const wfThis = fThisWeek.filter(d => d.workflow === wf);
      const wfLast = fLastWeek.filter(d => d.workflow === wf);
      if (wfThis.length === 0) return;

      const totalRuns = d3.sum(wfThis, d => d.runs);
      const totalFails = d3.sum(wfThis, d => d.failures);
      const currRate = totalRuns > 0 ? totalFails / totalRuns : 0;

      const prevRuns = d3.sum(wfLast, d => d.runs);
      const prevFails = d3.sum(wfLast, d => d.failures);
      const prevRate = prevRuns > 0 ? prevFails / prevRuns : 0;

      const ppDelta = (currRate - prevRate) * 100;
      const isPositive = ppDelta <= 0; // lower failure is better

      const card = container.append("div").attr("class", "card");
      card.append("div").attr("class", "label").text(`${wf} fail`);
      card.append("div").attr("class", "value").text((currRate * 100).toFixed(1) + "%");
      if (wfLast.length > 0) {
        card.append("div")
          .attr("class", `delta ${isPositive ? "positive" : "negative"}`)
          .text(`${ppDelta >= 0 ? "+" : ""}${ppDelta.toFixed(1)}pp vs prev 7d`);
      }
    });

    // Community contribution summary cards (org-wide, unfiltered by repo).
    const cThisWeek = communityData.filter(d => d.date >= weekAgoStr);
    const cLastWeek = communityData.filter(d => d.date >= twoWeeksAgoStr && d.date < weekAgoStr);
    const communityMetrics = [
      { label: "Issues Filed (external)", key: "issues_opened_external" },
      { label: "Issues Closed via PR (external)", key: "issues_closed_via_pr_external" },
      { label: "Issues Closed Other (external)", key: "issues_closed_other_external" },
      { label: "PRs Opened (core)", key: "prs_opened_core" },
      { label: "External PR Reviews", key: "pr_reviews_external" },
    ];
    communityMetrics.forEach(m => {
      const curr = d3.sum(cThisWeek, d => d[m.key]);
      const prev = d3.sum(cLastWeek, d => d[m.key]);
      const delta = prev > 0 ? ((curr - prev) / prev * 100) : 0;

      const card = container.append("div").attr("class", "card");
      card.append("div").attr("class", "label").text(m.label);
      card.append("div").attr("class", "value").text(curr);
      if (prev > 0) {
        card.append("div")
          .attr("class", `delta ${delta >= 0 ? "positive" : "negative"}`)
          .text(`${delta >= 0 ? "+" : ""}${delta.toFixed(0)}% vs prev 7d`);
      }
    });
  }

  // --- Frequency Chart ---
  function renderFrequencyChart(daily) {
    const container = d3.select("#chart-frequency");
    if (daily.length === 0) { container.html("<p>No data</p>"); return; }
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);
    const x = xTimeScale(daily, dims.innerW);
    const maxMerges = d3.max(daily, d => d.prs_merged) || 1;
    const y = yScale([0, maxMerges * 1.15]).range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    drawYAxis(g, y);

    g.append("path")
      .datum(daily)
      .attr("fill", "none")
      .attr("stroke", "var(--chart-1)")
      .attr("stroke-width", 2)
      .attr("opacity", seriesOpacity("frequency", "merges"))
      .attr("d", d3.line()
        .x(d => x(new Date(d.date)))
        .y(d => y(d.prs_merged))
        .curve(d3.curveMonotoneX));

    const withReleases = daily.filter(d => d.releases > 0);
    g.selectAll(".release-dot")
      .data(withReleases)
      .join("circle")
      .attr("class", "release-dot")
      .attr("cx", d => x(new Date(d.date)))
      .attr("cy", d => y(d.prs_merged))
      .attr("r", d => 3 + 2 * Math.sqrt(d.releases))
      .attr("fill", "var(--chart-2)")
      .attr("stroke", "var(--bg)")
      .attr("stroke-width", 2)
      .attr("opacity", seriesOpacity("frequency", "releases"));

    const byDay = new Map(daily.map(d => [d.date, d]));
    addCrosshair(g, dims, x, "frequency", [...byDay.keys()], [
      { name: "merges", color: "var(--chart-1)", text: day => `Merges: ${num(byDay.get(day).prs_merged)}` },
      { name: "releases", color: "var(--chart-2)", text: day => `Releases: ${byDay.get(day).releases}` },
    ]);

    makeLegend(g, "frequency", [
      { name: "merges", label: "Merges/day", color: "var(--chart-1)" },
      { name: "releases", label: "Release", color: "var(--chart-2)", dot: true },
    ]);
  }

  // --- Lead Time Chart ---
  function renderLeadTimeChart(daily) {
    const container = d3.select("#chart-leadtime");
    const withData = daily.filter(d => d.pr_lead_time_median_hours > 0);
    if (withData.length === 0) { container.html("<p>No data</p>"); return; }
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);
    const x = xTimeScale(withData, dims.innerW);
    const maxH = d3.max(withData, d => d.pr_lead_time_median_hours) || 1;
    const y = yScale([0, Math.max(maxH * 1.15, 48)]).range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    drawYAxis(g, y);

    doraLine(g, y, 1, "Elite (<1h)", "var(--positive)", dims.innerW);
    doraLine(g, y, 24, "High (<1d)", "var(--chart-1)", dims.innerW);
    doraLine(g, y, 168, "Medium (<1w)", "var(--chart-2)", dims.innerW);

    g.append("path")
      .datum(withData)
      .attr("fill", "var(--chart-3)")
      .attr("fill-opacity", 0.15 * seriesOpacity("leadtime", "leadtime"))
      .attr("d", d3.area()
        .x(d => x(new Date(d.date)))
        .y0(dims.innerH)
        .y1(d => y(d.pr_lead_time_median_hours))
        .curve(d3.curveMonotoneX));

    g.append("path")
      .datum(withData)
      .attr("fill", "none")
      .attr("stroke", "var(--chart-3)")
      .attr("stroke-width", 2)
      .attr("opacity", seriesOpacity("leadtime", "leadtime"))
      .attr("d", d3.line()
        .x(d => x(new Date(d.date)))
        .y(d => y(d.pr_lead_time_median_hours))
        .curve(d3.curveMonotoneX));

    const byDay = new Map(withData.map(d => [d.date, d]));
    addCrosshair(g, dims, x, "leadtime", [...byDay.keys()], [
      { name: "leadtime", color: "var(--chart-3)", text: day => `Median lead time: ${byDay.get(day).pr_lead_time_median_hours.toFixed(1)}h` },
    ]);

    makeLegend(g, "leadtime", [
      { name: "leadtime", label: "Lead time", color: "var(--chart-3)" },
    ]);
  }

  // --- PR Volume Chart ---
  function renderPRVolumeChart(daily) {
    const container = d3.select("#chart-pr-volume");
    if (daily.length === 0) { container.html("<p>No data</p>"); return; }
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);
    const x = xTimeScale(daily, dims.innerW);
    const maxPR = d3.max(daily, d => d.prs_opened + d.prs_merged + d.prs_closed) || 1;
    const y = yScale([0, maxPR * 1.15]).range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    drawYAxis(g, y);

    const keys = ["prs_opened", "prs_merged", "prs_closed"];
    const colors = ["var(--chart-4)", "var(--chart-1)", "var(--chart-5)"];
    const labels = ["Opened", "Merged", "Closed"];

    keys.forEach((key, i) => {
      g.append("path")
        .datum(daily)
        .attr("fill", "none")
        .attr("stroke", colors[i])
        .attr("stroke-width", 2)
        .attr("opacity", seriesOpacity("pr-volume", labels[i]))
        .attr("d", d3.line()
          .x(d => x(new Date(d.date)))
          .y(d => y(d[key]))
          .curve(d3.curveMonotoneX));
    });

    const byDay = new Map(daily.map(d => [d.date, d]));
    addCrosshair(g, dims, x, "pr-volume", [...byDay.keys()], keys.map((key, i) => ({
      name: labels[i], color: colors[i], text: day => `${labels[i]}: ${num(byDay.get(day)[key])}`,
    })), true);

    makeLegend(g, "pr-volume", labels.map((label, i) => ({
      name: label, label, color: colors[i],
    })));
  }

  // --- Issue Volume Chart ---
  function renderIssueVolumeChart(daily) {
    const container = d3.select("#chart-issue-volume");
    if (daily.length === 0) { container.html("<p>No data</p>"); return; }
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);
    const x = xTimeScale(daily, dims.innerW);
    const maxIss = d3.max(daily, d => Math.max(d.issues_opened, d.issues_closed)) || 1;
    const y = yScale([0, maxIss * 1.15]).range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    drawYAxis(g, y);

    const keys = ["issues_opened", "issues_closed"];
    const colors = ["var(--chart-4)", "var(--chart-3)"];
    const labels = ["Opened", "Closed"];

    keys.forEach((key, i) => {
      const op = seriesOpacity("issue-volume", labels[i]);
      g.append("path")
        .datum(daily)
        .attr("fill", colors[i])
        .attr("fill-opacity", 0.1 * op)
        .attr("d", d3.area()
          .x(d => x(new Date(d.date)))
          .y0(dims.innerH)
          .y1(d => y(d[key]))
          .curve(d3.curveMonotoneX));

      g.append("path")
        .datum(daily)
        .attr("fill", "none")
        .attr("stroke", colors[i])
        .attr("stroke-width", 2)
        .attr("opacity", op)
        .attr("d", d3.line()
          .x(d => x(new Date(d.date)))
          .y(d => y(d[key]))
          .curve(d3.curveMonotoneX));
    });

    const byDay = new Map(daily.map(d => [d.date, d]));
    addCrosshair(g, dims, x, "issue-volume", [...byDay.keys()], keys.map((key, i) => ({
      name: labels[i], color: colors[i], text: day => `${labels[i]}: ${num(byDay.get(day)[key])}`,
    })), true);

    makeLegend(g, "issue-volume", labels.map((label, i) => ({
      name: label, label, color: colors[i],
    })));
  }

  // --- PR WIP Chart ---
  function renderPRWipChart(daily) {
    const container = d3.select("#chart-pr-wip");
    const withData = daily.filter(d => d.prs_open > 0);
    if (withData.length === 0) { container.html("<p>No data</p>"); return; }
    container.select("p").remove();
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);
    const x = xTimeScale(withData, dims.innerW);
    const maxOpen = d3.max(withData, d => d.prs_open) || 1;
    const y = yScale([0, maxOpen * 1.15]).range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    drawYAxis(g, y);

    g.append("path")
      .datum(withData)
      .attr("fill", "var(--chart-4)")
      .attr("fill-opacity", 0.15 * seriesOpacity("pr-wip", "open"))
      .attr("d", d3.area()
        .x(d => x(new Date(d.date)))
        .y0(dims.innerH)
        .y1(d => y(d.prs_open))
        .curve(d3.curveMonotoneX));

    g.append("path")
      .datum(withData)
      .attr("fill", "none")
      .attr("stroke", "var(--chart-4)")
      .attr("stroke-width", 2)
      .attr("opacity", seriesOpacity("pr-wip", "open"))
      .attr("d", d3.line()
        .x(d => x(new Date(d.date)))
        .y(d => y(d.prs_open))
        .curve(d3.curveMonotoneX));

    const byDay = new Map(withData.map(d => [d.date, d]));
    addCrosshair(g, dims, x, "pr-wip", [...byDay.keys()], [
      { name: "open", color: "var(--chart-4)", text: day => `Open PRs: ${Math.round(byDay.get(day).prs_open)}` },
    ]);

    makeLegend(g, "pr-wip", [
      { name: "open", label: "Open PRs", color: "var(--chart-4)" },
    ]);
  }

  // --- Agent Run Volume Chart ---
  const workflowColors = d3.scaleOrdinal(d3.schemeTableau10);

  function renderRunVolumeChart(data) {
    const container = d3.select("#chart-run-volume");
    if (data.length === 0) { container.select("svg").remove(); container.html("<p>No data</p>"); return; }
    container.select("p").remove();
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);

    const workflows = [...new Set(data.map(d => d.workflow))].sort();
    const x = d3.scaleTime()
      .domain(d3.extent(data, d => new Date(d.date)))
      .range([0, dims.innerW]);
    const maxRuns = d3.max(data, d => d.runs) || 1;
    const y = yScale([0, maxRuns * 1.15]).range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    drawYAxis(g, y);

    workflows.forEach(wf => {
      const wfData = data.filter(d => d.workflow === wf).sort((a, b) => a.date.localeCompare(b.date));
      const color = workflowColors(wf);

      g.append("path")
        .datum(wfData)
        .attr("fill", "none")
        .attr("stroke", color)
        .attr("stroke-width", 1.5)
        .attr("opacity", seriesOpacity("run-volume", wf))
        .attr("d", d3.line()
          .x(d => x(new Date(d.date)))
          .y(d => y(d.runs))
          .curve(d3.curveMonotoneX));
    });

    const byKey = new Map(data.map(d => [`${d.date}|${d.workflow}`, d]));
    addCrosshair(g, dims, x, "run-volume", [...new Set(data.map(d => d.date))], workflows.map(wf => ({
      name: wf, color: workflowColors(wf), text: day => {
        const d = byKey.get(`${day}|${wf}`);
        return d ? `${wf}: ${d.runs} runs, ${d.failures} failed` : null;
      },
    })));

    makeLegend(g, "run-volume", workflows.map(wf => ({
      name: wf, label: wf, color: workflowColors(wf),
    })));
  }

  // --- Agent Failure Rate Chart ---
  function renderFailureRateChart(data) {
    const container = d3.select("#chart-failure-rate");
    if (data.length === 0) { container.select("svg").remove(); container.html("<p>No data</p>"); return; }
    container.select("p").remove();
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);

    const workflows = [...new Set(data.map(d => d.workflow))].sort();
    const x = d3.scaleTime()
      .domain(d3.extent(data, d => new Date(d.date)))
      .range([0, dims.innerW]);
    const y = d3.scaleLinear()
      .domain([0, 1])
      .range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    g.append("g").attr("class", "axis").call(
      d3.axisLeft(y).ticks(5).tickFormat(d3.format(".0%"))
    );

    workflows.forEach(wf => {
      const wfData = data.filter(d => d.workflow === wf).sort((a, b) => a.date.localeCompare(b.date));
      const color = workflowColors(wf);

      g.append("path")
        .datum(wfData)
        .attr("fill", "none")
        .attr("stroke", color)
        .attr("stroke-width", 1.5)
        .attr("opacity", seriesOpacity("failure-rate", wf))
        .attr("d", d3.line()
          .defined(d => !isNaN(d.failure_rate))
          .x(d => x(new Date(d.date)))
          .y(d => y(d.failure_rate))
          .curve(d3.curveMonotoneX));
    });

    const byKey = new Map(data.map(d => [`${d.date}|${d.workflow}`, d]));
    addCrosshair(g, dims, x, "failure-rate", [...new Set(data.map(d => d.date))], workflows.map(wf => ({
      name: wf, color: workflowColors(wf), text: day => {
        const d = byKey.get(`${day}|${wf}`);
        return d && !isNaN(d.failure_rate)
          ? `${wf}: ${(d.failure_rate * 100).toFixed(1)}% (${d.failures}/${d.runs} failed)` : null;
      },
    })), true);

    makeLegend(g, "failure-rate", workflows.map(wf => ({
      name: wf, label: wf, color: workflowColors(wf),
    })));
  }

  // --- Repo Table ---
  function renderRepoTable(data) {
    const tbody = d3.select("#repo-table tbody");
    tbody.html("");

    const byRepo = d3.rollup(data, rows => ({
      prs_merged: d3.sum(rows, d => d.prs_merged),
      prs_opened: d3.sum(rows, d => d.prs_opened),
      issues_opened: d3.sum(rows, d => d.issues_opened),
      issues_closed: d3.sum(rows, d => d.issues_closed),
      releases: d3.sum(rows, d => d.releases),
      pr_lead_time_median_hours: d3.median(rows.filter(r => r.pr_lead_time_median_hours > 0), d => d.pr_lead_time_median_hours) || 0,
    }), d => d.repo);

    const rows = Array.from(byRepo, ([repo, vals]) => ({ repo, ...vals }))
      .sort((a, b) => b.prs_merged - a.prs_merged);

    rows.forEach(r => {
      const tr = tbody.append("tr");
      tr.append("td").text(r.repo);
      tr.append("td").text(r.prs_merged);
      tr.append("td").text(r.prs_opened);
      tr.append("td").text(r.issues_opened);
      tr.append("td").text(r.issues_closed);
      tr.append("td").text(r.releases);
      tr.append("td").text(r.pr_lead_time_median_hours.toFixed(1));
    });

    d3.selectAll("#repo-table th").on("click", function () {
      const col = this.dataset.col;
      const sorted = [...rows].sort((a, b) => {
        if (col === "repo") return a.repo.localeCompare(b.repo);
        return b[col] - a[col];
      });
      tbody.html("");
      sorted.forEach(r => {
        const tr = tbody.append("tr");
        tr.append("td").text(r.repo);
        tr.append("td").text(r.prs_merged);
        tr.append("td").text(r.prs_opened);
        tr.append("td").text(r.issues_opened);
        tr.append("td").text(r.issues_closed);
        tr.append("td").text(r.releases);
        tr.append("td").text(r.pr_lead_time_median_hours.toFixed(1));
      });
    });
  }

  // --- Rework Rate Chart ---
  function renderReworkRateChart(data) {
    const container = d3.select("#chart-rework-rate");
    if (data.length === 0) { container.html("<p>No data</p>"); return; }
    container.select("p").remove();
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);

    const bots = [...new Set(data.map(d => d.bot))];
    const x = d3.scaleTime()
      .domain(d3.extent(data, d => new Date(d.date)))
      .range([0, dims.innerW]);
    const y = d3.scaleLinear()
      .domain([0, 1])
      .range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    g.append("g").attr("class", "axis").call(
      d3.axisLeft(y).ticks(5).tickFormat(d3.format(".0%"))
    );

    bots.forEach(bot => {
      const botData = data.filter(d => d.bot === bot);
      const isAggregate = bot === "__aggregate__";
      const color = isAggregate ? "var(--fg)" : botColors(bot);
      const width = isAggregate ? 3 : 1.5;
      const dasharray = isAggregate ? "6 3" : "none";
      const legendName = isAggregate ? "Aggregate" : bot;

      g.append("path")
        .datum(botData)
        .attr("fill", "none")
        .attr("stroke", color)
        .attr("stroke-width", width)
        .attr("stroke-dasharray", dasharray)
        .attr("opacity", seriesOpacity("rework-rate", legendName))
        .attr("d", d3.line()
          .defined(d => !isNaN(d.rework_rate))
          .x(d => x(new Date(d.date)))
          .y(d => y(d.rework_rate))
          .curve(d3.curveMonotoneX));
    });

    const byKey = new Map(data.map(d => [`${d.date}|${d.bot}`, d]));
    addCrosshair(g, dims, x, "rework-rate", [...new Set(data.map(d => d.date))], bots.map(bot => {
      const name = bot === "__aggregate__" ? "Aggregate" : bot;
      return {
        name, color: bot === "__aggregate__" ? "var(--fg)" : botColors(bot), text: day => {
          const d = byKey.get(`${day}|${bot}`);
          return d && !isNaN(d.rework_rate)
            ? `${name}: ${(d.rework_rate * 100).toFixed(1)}% (${d.items_reworked}/${d.items_touched})` : null;
        },
      };
    }), true);

    const displayBots = bots.filter(b => b !== "__aggregate__");
    makeLegend(g, "rework-rate", [
      ...displayBots.map(bot => ({
        name: bot, label: bot, color: botColors(bot),
      })),
      { name: "Aggregate", label: "Aggregate", color: "var(--fg)", dash: "6 3" },
    ]);
  }

  // --- Bot Activity Chart ---
  function renderBotActivityChart(data) {
    const container = d3.select("#chart-bot-activity");
    if (data.length === 0) { container.html("<p>No data</p>"); return; }
    container.select("p").remove();
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);

    const bots = [...new Set(data.map(d => d.bot))];
    const x = d3.scaleTime()
      .domain(d3.extent(data, d => new Date(d.date)))
      .range([0, dims.innerW]);
    const maxTouched = d3.max(data, d => d.items_touched) || 1;
    const y = yScale([0, maxTouched * 1.15]).range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    drawYAxis(g, y);

    bots.forEach(bot => {
      const botData = data.filter(d => d.bot === bot);
      const isAggregate = bot === "__aggregate__";
      const color = isAggregate ? "var(--fg)" : botColors(bot);
      const width = isAggregate ? 3 : 1.5;
      const dasharray = isAggregate ? "6 3" : "none";
      const legendName = isAggregate ? "Aggregate" : bot;

      g.append("path")
        .datum(botData)
        .attr("fill", "none")
        .attr("stroke", color)
        .attr("stroke-width", width)
        .attr("stroke-dasharray", dasharray)
        .attr("opacity", seriesOpacity("bot-activity", legendName))
        .attr("d", d3.line()
          .x(d => x(new Date(d.date)))
          .y(d => y(d.items_touched))
          .curve(d3.curveMonotoneX));
    });

    const byKey = new Map(data.map(d => [`${d.date}|${d.bot}`, d]));
    addCrosshair(g, dims, x, "bot-activity", [...new Set(data.map(d => d.date))], bots.map(bot => {
      const name = bot === "__aggregate__" ? "Aggregate" : bot;
      return {
        name, color: bot === "__aggregate__" ? "var(--fg)" : botColors(bot), text: day => {
          const d = byKey.get(`${day}|${bot}`);
          return d ? `${name}: ${d.items_touched} touched, ${d.items_reworked} reworked` : null;
        },
      };
    }), true);

    const displayBots = bots.filter(b => b !== "__aggregate__");
    makeLegend(g, "bot-activity", [
      ...displayBots.map(bot => ({
        name: bot, label: bot, color: botColors(bot),
      })),
      { name: "Aggregate", label: "Aggregate", color: "var(--fg)", dash: "6 3" },
    ]);
  }

  // --- Community: Issue Attribution Chart ---
  function renderCommunityIssuesChart(daily) {
    const container = d3.select("#chart-community-issues");
    if (daily.length === 0) { container.select("svg").remove(); container.html("<p>No data</p>"); return; }
    container.select("p").remove();
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);
    const x = xTimeScale(daily, dims.innerW);
    const maxVal = d3.max(daily, d => Math.max(
      d.issues_opened_external, d.issues_closed_via_pr_external, d.issues_closed_other_external
    )) || 1;
    const y = yScale([0, maxVal * 1.15]).range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    drawYAxis(g, y);

    const keys = ["issues_opened_external", "issues_closed_via_pr_external", "issues_closed_other_external"];
    const colors = ["var(--chart-4)", "var(--chart-1)", "var(--chart-5)"];
    const labels = ["Opened (external)", "Closed via PR (external)", "Closed other (external)"];

    keys.forEach((key, i) => {
      g.append("path")
        .datum(daily)
        .attr("fill", "none")
        .attr("stroke", colors[i])
        .attr("stroke-width", 2)
        .attr("opacity", seriesOpacity("community-issues", labels[i]))
        .attr("d", d3.line()
          .x(d => x(new Date(d.date)))
          .y(d => y(d[key]))
          .curve(d3.curveMonotoneX));
    });

    const byDay = new Map(daily.map(d => [d.date, d]));
    addCrosshair(g, dims, x, "community-issues", [...byDay.keys()], keys.map((key, i) => ({
      name: labels[i], color: colors[i], text: day => `${labels[i]}: ${num(byDay.get(day)[key])}`,
    })), true);

    makeLegend(g, "community-issues", labels.map((label, i) => ({
      name: label, label, color: colors[i],
    })));
  }

  // --- Community: PR Attribution Chart ---
  function renderCommunityPRChart(daily) {
    const container = d3.select("#chart-community-prs");
    if (daily.length === 0) { container.select("svg").remove(); container.html("<p>No data</p>"); return; }
    container.select("p").remove();
    const dims = chartDimensions(container);
    const g = createSvg(container, dims);
    const x = xTimeScale(daily, dims.innerW);
    const maxVal = d3.max(daily, d => Math.max(d.prs_opened_core, d.pr_reviews_external)) || 1;
    const y = yScale([0, maxVal * 1.15]).range([dims.innerH, 0]);

    drawGrid(g, y, dims.innerW);
    drawXAxis(g, x, dims.innerH);
    drawYAxis(g, y);

    const keys = ["prs_opened_core", "pr_reviews_external"];
    const colors = ["var(--chart-2)", "var(--chart-3)"];
    const labels = ["Opened by core team", "External reviews"];

    keys.forEach((key, i) => {
      g.append("path")
        .datum(daily)
        .attr("fill", "none")
        .attr("stroke", colors[i])
        .attr("stroke-width", 2)
        .attr("opacity", seriesOpacity("community-prs", labels[i]))
        .attr("d", d3.line()
          .x(d => x(new Date(d.date)))
          .y(d => y(d[key]))
          .curve(d3.curveMonotoneX));
    });

    const byDay = new Map(daily.map(d => [d.date, d]));
    addCrosshair(g, dims, x, "community-prs", [...byDay.keys()], keys.map((key, i) => ({
      name: labels[i], color: colors[i], text: day => `${labels[i]}: ${num(byDay.get(day)[key])}`,
    })), true);

    makeLegend(g, "community-prs", labels.map((label, i) => ({
      name: label, label, color: colors[i],
    })));
  }

  // --- Render all ---
  function render() {
    const data = filterData();
    const daily = aggregateByDate(data);
    renderSummaryCards(daily);
    renderFrequencyChart(daily);
    renderLeadTimeChart(daily);
    renderPRVolumeChart(daily);
    renderPRWipChart(daily);
    renderIssueVolumeChart(daily);
    renderRepoTable(data);
    const fData = filterFailureData();
    renderRunVolumeChart(fData);
    renderFailureRateChart(fData);
    const rData = filterReworkData();
    renderReworkRateChart(rData);
    renderBotActivityChart(rData);
    const cData = filterCommunityData();
    renderCommunityIssuesChart(cData);
    renderCommunityPRChart(cData);
  }

  render();
  let resizeTimer;
  let renderedWidth = window.innerWidth;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    // The redraw removes the hovered chart without a mouseleave, so hide the tooltip first.
    // Height-only resizes (a mobile address bar) skip it, which also keeps the table's sort.
    resizeTimer = setTimeout(() => {
      if (window.innerWidth === renderedWidth) return;
      renderedWidth = window.innerWidth;
      hideTooltip();
      render();
    }, 150);
  });

  // --- ToC scroll spy ---
  const tocLinks = document.querySelectorAll(".toc a");
  const tocTargets = Array.from(tocLinks).map(a => ({
    link: a,
    target: document.querySelector(a.getAttribute("href")),
  })).filter(t => t.target);

  function updateToc() {
    let current = tocTargets[0];
    const scrollY = window.scrollY + 80;
    for (const t of tocTargets) {
      if (t.target.offsetTop <= scrollY) current = t;
    }
    tocLinks.forEach(a => a.classList.remove("active"));
    if (current) current.link.classList.add("active");
  }

  window.addEventListener("scroll", updateToc, { passive: true });
  updateToc();

  // Smooth scroll for ToC links.
  tocLinks.forEach(a => {
    a.addEventListener("click", e => {
      e.preventDefault();
      const target = document.querySelector(a.getAttribute("href"));
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
})();

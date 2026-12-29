(() => {
  'use strict';

  const METERS_TO_FEET = 3.28084;
  const RADAR_MAX_DEG = 40;
  const RADAR_STOPS = [
    { deg: 0, rgb: [59, 130, 246] },   // #3b82f6 Blue — flat / uphill
    { deg: 4, rgb: [6, 182, 212] },    // #06b6d4 Cyan — cat-track / glide
    { deg: 10, rgb: [34, 197, 94] },   // #22c55e Green — easy
    { deg: 17, rgb: [234, 179, 8] },   // #eab308 Yellow — moderate
    { deg: 24, rgb: [249, 115, 22] },  // #f97316 Orange — steep blue / black
    { deg: 32, rgb: [239, 68, 68] },   // #ef4444 Red — steep black
    { deg: 40, rgb: [217, 70, 239] },  // #d946ef Magenta — extreme / 2× black
  ];

  function escHtml(val) {
    if (val == null) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatEleFt(m) {
    return `${Math.round((Number(m) || 0) * METERS_TO_FEET).toLocaleString('en-US')} ft`;
  }

  function formatVertFt(m) {
    return `${Math.round(Math.abs(Number(m) || 0) * METERS_TO_FEET).toLocaleString('en-US')} ft`;
  }

  function formatDist(m) {
    const v = Number(m) || 0;
    if (v <= 0) return '0 ft';
    const ft = v * METERS_TO_FEET;
    if (ft < 2640) return `${Math.round(ft).toLocaleString('en-US')} ft`;
    return `${(ft / 5280).toFixed(1)} mi`;
  }

  function pitchToRadarColor(deg) {
    const d = Number.isFinite(Number(deg)) ? Number(deg) : 0;
    const clamped = Math.max(0, Math.min(RADAR_MAX_DEG, d));
    for (let i = 1; i < RADAR_STOPS.length; i++) {
      const lo = RADAR_STOPS[i - 1];
      const hi = RADAR_STOPS[i];
      if (clamped <= hi.deg) {
        const t = hi.deg > lo.deg ? (clamped - lo.deg) / (hi.deg - lo.deg) : 0;
        const r = Math.round(lo.rgb[0] + (hi.rgb[0] - lo.rgb[0]) * t);
        const g = Math.round(lo.rgb[1] + (hi.rgb[1] - lo.rgb[1]) * t);
        const b = Math.round(lo.rgb[2] + (hi.rgb[2] - lo.rgb[2]) * t);
        return `rgb(${r},${g},${b})`;
      }
    }
    const last = RADAR_STOPS[RADAR_STOPS.length - 1].rgb;
    return `rgb(${last[0]},${last[1]},${last[2]})`;
  }

  function buildGradientStops(grades) {
    if (!Array.isArray(grades) || grades.length === 0) {
      const c = pitchToRadarColor(0);
      return `<stop offset="0%" stop-color="${c}"/><stop offset="100%" stop-color="${c}"/>`;
    }
    const n = grades.length;
    const parts = [`<stop offset="0%" stop-color="${pitchToRadarColor(grades[0])}"/>`];
    for (let i = 0; i < n; i++) {
      const pct = (((i + 0.5) / n) * 100).toFixed(2);
      parts.push(`<stop offset="${pct}%" stop-color="${pitchToRadarColor(grades[i])}"/>`);
    }
    parts.push(`<stop offset="100%" stop-color="${pitchToRadarColor(grades[n - 1])}"/>`);
    return parts.join('');
  }

  function renderProfileHeadHtml(defaultReadoutHtml, mode) {
    const isGrade = mode === 'grade';
    return `
      <div class="sn-profile-head">
        <div class="sn-profile-readout" data-profile-readout>${defaultReadoutHtml}</div>
        <div class="sn-profile-mode" role="tablist" aria-label="Profile view">
          <button type="button" role="tab" aria-selected="${!isGrade}" class="sn-profile-tab ${!isGrade ? 'is-active' : ''}" data-act="profile-mode" data-mode="altitude">Altitude</button>
          <button type="button" role="tab" aria-selected="${isGrade}" class="sn-profile-tab ${isGrade ? 'is-active' : ''}" data-act="profile-mode" data-mode="grade">Grade</button>
        </div>
      </div>
    `;
  }

  function renderRadarLegendHtml(hasLifts) {
    const liftKey = hasLifts
      ? `<span class="sn-radar-lift-key"><span class="sn-radar-lift-dash" aria-hidden="true"></span>Lift</span>`
      : '';
    return `
      <div class="sn-radar-legend">
        <div class="sn-radar-bar-wrap">
          <div class="sn-radar-bar" aria-hidden="true"></div>
          <div class="sn-radar-ticks">
            <span>0° Flat</span>
            <span>10°</span>
            <span>20°</span>
            <span>30°</span>
            <span>40°+</span>
          </div>
        </div>
        ${liftKey}
      </div>
    `;
  }

  function buildTrailProfile(profile, chartMode = 'altitude') {
    if (!profile || !Array.isArray(profile.dm) || profile.dm.length === 0) {
      return { html: '', model: null };
    }
    const mode = chartMode === 'grade' ? 'grade' : 'altitude';
    const W = 320;
    const H = 68;
    const padT = 6;
    const padB = 4;
    const drawH = H - padT - padB;
    const stepM = Math.max(1, Number(profile.stepM || 10));
    const eles = [Number(profile.startEleM || 0)];
    const grades = [];
    for (const dInt of profile.dm) {
      const dm = Number(dInt) / 10;
      eles.push(eles[eles.length - 1] + dm);
      grades.push(Math.atan2(-dm, stepM) * (180 / Math.PI));
    }
    const totalDistM = grades.length * stepM;
    const minE = Math.min(...eles);
    const maxE = Math.max(...eles);
    const span = Math.max(15, maxE - minE);
    const maxGrade = Math.max(0, ...grades);
    const yMaxDeg = Math.min(60, Math.max(35, Math.ceil(maxGrade / 5) * 5));
    const xAt = (i) => (i / Math.max(1, grades.length)) * W;
    const yAtEle = (e) => padT + drawH - ((e - minE) / span) * drawH;
    const yAtDeg = (g) => padT + drawH - (Math.max(0, Math.min(yMaxDeg, g)) / yMaxDeg) * drawH;

    let gridLines;
    let yLabels;
    let linePts;
    if (mode === 'grade') {
      const g25 = yAtDeg(25).toFixed(1);
      const g15 = yAtDeg(15).toFixed(1);
      const g0 = yAtDeg(0).toFixed(1);
      gridLines = [
        `<line x1="0" y1="${g25}" x2="${W}" y2="${g25}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
        `<line x1="0" y1="${g15}" x2="${W}" y2="${g15}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
        `<line x1="0" y1="${g0}" x2="${W}" y2="${g0}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
      ].join('');
      yLabels = [`${yMaxDeg}°`, `${Math.round(yMaxDeg / 2)}°`, '0°'];
      const pts = [`0.0,${yAtDeg(grades[0]).toFixed(1)}`];
      for (let i = 0; i < grades.length; i++) {
        pts.push(`${xAt(i + 0.5).toFixed(1)},${yAtDeg(grades[i]).toFixed(1)}`);
      }
      pts.push(`${W.toFixed(1)},${yAtDeg(grades[grades.length - 1]).toFixed(1)}`);
      linePts = pts.join(' ');
    } else {
      const yTop = padT.toFixed(1);
      const yMid = (padT + drawH / 2).toFixed(1);
      const yBot = (padT + drawH).toFixed(1);
      gridLines = [
        `<line x1="0" y1="${yTop}" x2="${W}" y2="${yTop}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
        `<line x1="0" y1="${yMid}" x2="${W}" y2="${yMid}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
        `<line x1="0" y1="${yBot}" x2="${W}" y2="${yBot}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
      ].join('');
      yLabels = [formatEleFt(maxE), formatEleFt((maxE + minE) / 2), formatEleFt(minE)];
      linePts = eles.map((e, i) => `${xAt(i).toFixed(1)},${yAtEle(e).toFixed(1)}`).join(' ');
    }

    const gradId = 'sn-radar-trail';
    const delta = eles[eles.length - 1] - eles[0];
    const defaultReadoutHtml = `${formatEleFt(eles[0])} → ${formatEleFt(eles[eles.length - 1])} · ${delta > 0 ? '↑' : '↓'}${formatVertFt(delta)}`;
    const ariaLabel = mode === 'grade'
      ? 'Trail steepness grade profile'
      : 'Trail elevation and steepness profile';

    const html = `
      <div class="sn-profile-wrap">
        ${renderProfileHeadHtml(defaultReadoutHtml, mode)}
        <div class="sn-profile-body">
          <div class="sn-profile-yaxis" aria-hidden="true">
            <span>${yLabels[0]}</span>
            <span>${yLabels[1]}</span>
            <span>${yLabels[2]}</span>
          </div>
          <div class="sn-profile-plot" data-profile-key="trail">
            <svg class="sn-profile-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${ariaLabel}">
              <defs>
                <linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="0" gradientUnits="objectBoundingBox">
                  ${buildGradientStops(grades)}
                </linearGradient>
              </defs>
              ${gridLines}
              <polygon points="${linePts} ${W},${H} 0,${H}" fill="url(#${gradId})" fill-opacity="0.86"/>
              <polyline points="${linePts}" fill="none" stroke="var(--bg-subtle)" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
              <polyline points="${linePts}" fill="none" stroke="var(--text-primary)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
            </svg>
            <div class="sn-profile-cursor" aria-hidden="true"></div>
            <div class="sn-profile-dot" aria-hidden="true"></div>
          </div>
        </div>
        <div class="sn-profile-xaxis">
          <span>0 ft</span>
          <span>${escHtml(formatDist(totalDistM / 2))}</span>
          <span>${escHtml(formatDist(totalDistM))}</span>
        </div>
        ${renderRadarLegendHtml(false)}
      </div>
    `;

    const model = {
      type: 'trail',
      mode,
      W,
      H,
      padT,
      padB,
      drawH,
      minE,
      maxE,
      span,
      yMaxDeg,
      stepM,
      totalDistM,
      eles,
      grades,
      defaultReadoutHtml,
    };
    return { html, model };
  }

  function buildRouteProfile(profileLegs, chartMode = 'altitude') {
    if (!Array.isArray(profileLegs) || profileLegs.length === 0) {
      return { html: '', model: null };
    }
    const mode = chartMode === 'grade' ? 'grade' : 'altitude';
    const W = 320;
    const H = 88;
    const padT = 6;
    const padB = 4;
    const drawH = H - padT - padB;
    const liftPx = 22;
    const liftCount = profileLegs.filter((l) => l.kind === 'lift').length;
    const totalSkiDist = profileLegs
      .filter((l) => l.kind !== 'lift')
      .reduce((s, l) => s + Math.max(10, Number(l.distanceM || 0)), 0);
    const allEles = [];
    const allGrades = [];
    for (const l of profileLegs) {
      for (const e of l.elevationsM || []) allEles.push(Number(e));
      if (l.kind !== 'lift') {
        for (const g of l.gradesDeg || []) allGrades.push(Number(g));
      }
    }
    if (allEles.length < 2) {
      return { html: '', model: null };
    }

    const minE = Math.min(...allEles);
    const maxE = Math.max(...allEles);
    const span = Math.max(20, maxE - minE);
    const maxGrade = allGrades.length ? Math.max(0, ...allGrades) : 0;
    const yMaxDeg = Math.min(60, Math.max(35, Math.ceil(maxGrade / 5) * 5));
    const yAtEle = (e) => padT + drawH - ((e - minE) / span) * drawH;
    const yAtDeg = (g) => padT + drawH - (Math.max(0, Math.min(yMaxDeg, g)) / yMaxDeg) * drawH;

    // Allocate horizontal widths and normalize to exact W
    const rawLiftW = liftCount * liftPx;
    const availSkiW = Math.max(60, W - rawLiftW);
    const rawWidths = profileLegs.map((leg) => (
      leg.kind === 'lift'
        ? liftPx
        : Math.max(8, (Math.max(10, Number(leg.distanceM || 0)) / Math.max(1, totalSkiDist)) * availSkiW)
    ));
    const rawTotalW = rawWidths.reduce((s, w) => s + w, 0) || W;
    const wScale = W / rawTotalW;

    let curX = 0;
    let skiDistBeforeM = 0;
    let routeDistAcc = 0;
    const defsParts = [];
    const bodyParts = [];
    const modelLegs = [];

    profileLegs.forEach((leg, legIdx) => {
      const legWithRouteOffset = Object.assign({}, leg, { routeDistBeforeM: routeDistAcc });
      routeDistAcc += Math.max(0, Number(leg.distanceM || 0));
      leg = legWithRouteOffset;
      const w = rawWidths[legIdx] * wScale;
      const x0 = curX;
      const x1 = legIdx === profileLegs.length - 1 ? W : curX + w;
      const segW = Math.max(1, x1 - x0);
      curX = x1;
      const stepIdx = Number(leg.stepIndex || 0);

      if (leg.kind === 'lift') {
        const sEle = Number(leg.startEleM != null ? leg.startEleM : minE);
        const eEle = Number(leg.endEleM != null ? leg.endEleM : minE);
        const lineSvg = mode === 'grade'
          ? `<line x1="${((x0 + x1) * 0.5).toFixed(1)}" y1="${padT.toFixed(1)}" x2="${((x0 + x1) * 0.5).toFixed(1)}" y2="${(H - padB).toFixed(1)}" stroke="var(--lift-red)" stroke-width="2" stroke-dasharray="4,3" vector-effect="non-scaling-stroke"/>`
          : `<line x1="${x0.toFixed(1)}" y1="${yAtEle(sEle).toFixed(1)}" x2="${x1.toFixed(1)}" y2="${yAtEle(eEle).toFixed(1)}" stroke="var(--lift-red)" stroke-width="2" stroke-dasharray="4,3" vector-effect="non-scaling-stroke"/>`;
        bodyParts.push(`
          <g class="sn-profile-hit" data-act="focus-step" data-step-idx="${stepIdx}">
            <rect x="${x0.toFixed(1)}" y="0" width="${segW.toFixed(1)}" height="${H}" fill="var(--red-tint)"/>
            ${lineSvg}
          </g>
        `);
        modelLegs.push({
          kind: 'lift',
          name: leg.name || 'Lift',
          stepIndex: stepIdx,
          x0,
          x1,
          startEleM: sEle,
          endEleM: eEle,
          skiDistBeforeM,
          routeDistBeforeM: leg.routeDistBeforeM || 0,
          distanceM: Number(leg.distanceM || 0),
          sampleDistM: Array.isArray(leg.sampleDistM) && leg.sampleDistM.length >= 2
            ? leg.sampleDistM.map(Number)
            : [0, Math.max(1, Number(leg.distanceM || 0))],
        });
        return;
      }

      const eles = Array.isArray(leg.elevationsM) && leg.elevationsM.length >= 2
        ? leg.elevationsM.map(Number)
        : [Number(leg.startEleM != null ? leg.startEleM : minE), Number(leg.endEleM != null ? leg.endEleM : minE)];
      const grades = Array.isArray(leg.gradesDeg) && leg.gradesDeg.length === eles.length - 1
        ? leg.gradesDeg.map(Number)
        : new Array(eles.length - 1).fill(0);
      const legDistM = Math.max(10, Number(leg.distanceM || 0));
      const gradId = `sn-radar-leg-${legIdx}`;
      defsParts.push(`
        <linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="0" gradientUnits="objectBoundingBox">
          ${buildGradientStops(grades)}
        </linearGradient>
      `);

      let linePts;
      if (mode === 'grade') {
        const pts = [`${x0.toFixed(1)},${yAtDeg(grades[0]).toFixed(1)}`];
        for (let i = 0; i < grades.length; i++) {
          const px = x0 + ((i + 0.5) / grades.length) * segW;
          pts.push(`${px.toFixed(1)},${yAtDeg(grades[i]).toFixed(1)}`);
        }
        pts.push(`${x1.toFixed(1)},${yAtDeg(grades[grades.length - 1]).toFixed(1)}`);
        linePts = pts.join(' ');
      } else {
        linePts = eles.map((e, i) => `${(x0 + (i / Math.max(1, grades.length)) * segW).toFixed(1)},${yAtEle(e).toFixed(1)}`).join(' ');
      }

      bodyParts.push(`
        <g class="sn-profile-hit" data-act="focus-step" data-step-idx="${stepIdx}">
          <polygon points="${linePts} ${x1.toFixed(1)},${H} ${x0.toFixed(1)},${H}" fill="url(#${gradId})" fill-opacity="0.86"/>
          <polyline points="${linePts}" fill="none" stroke="var(--bg-subtle)" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
          <polyline points="${linePts}" fill="none" stroke="var(--text-primary)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
          <rect x="${x0.toFixed(1)}" y="0" width="${segW.toFixed(1)}" height="${H}" fill="transparent"/>
        </g>
      `);
      modelLegs.push({
        kind: 'ski',
        name: leg.name || 'Ski',
        stepIndex: stepIdx,
        x0,
        x1,
        eles,
        grades,
        skiDistBeforeM,
        routeDistBeforeM: leg.routeDistBeforeM || 0,
        distanceM: legDistM,
        sampleDistM: Array.isArray(leg.sampleDistM) && leg.sampleDistM.length === eles.length
          ? leg.sampleDistM.map(Number)
          : eles.map((_, idx) => (idx / Math.max(1, eles.length - 1)) * legDistM),
      });
      skiDistBeforeM += legDistM;
    });

    let gridLines;
    let yLabels;
    if (mode === 'grade') {
      const g25 = yAtDeg(25).toFixed(1);
      const g15 = yAtDeg(15).toFixed(1);
      const g0 = yAtDeg(0).toFixed(1);
      gridLines = [
        `<line x1="0" y1="${g25}" x2="${W}" y2="${g25}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
        `<line x1="0" y1="${g15}" x2="${W}" y2="${g15}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
        `<line x1="0" y1="${g0}" x2="${W}" y2="${g0}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
      ].join('');
      yLabels = [`${yMaxDeg}°`, `${Math.round(yMaxDeg / 2)}°`, '0°'];
    } else {
      const yTop = padT.toFixed(1);
      const yMid = (padT + drawH / 2).toFixed(1);
      const yBot = (padT + drawH).toFixed(1);
      gridLines = [
        `<line x1="0" y1="${yTop}" x2="${W}" y2="${yTop}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
        `<line x1="0" y1="${yMid}" x2="${W}" y2="${yMid}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
        `<line x1="0" y1="${yBot}" x2="${W}" y2="${yBot}" stroke="var(--border-strong)" stroke-dasharray="2,3" stroke-width="1" vector-effect="non-scaling-stroke"/>`,
      ].join('');
      yLabels = [formatEleFt(maxE), formatEleFt((maxE + minE) / 2), formatEleFt(minE)];
    }

    const defaultReadoutHtml = `${formatEleFt(minE)} – ${formatEleFt(maxE)} · tap or drag`;
    const midLabel = liftCount > 0
      ? `${liftCount} ${liftCount === 1 ? 'lift' : 'lifts'}`
      : formatDist(totalSkiDist / 2);
    const ariaLabel = mode === 'grade'
      ? 'Route steepness grade profile'
      : 'Route elevation and steepness profile';

    const html = `
      <div class="sn-profile-wrap">
        ${renderProfileHeadHtml(defaultReadoutHtml, mode)}
        <div class="sn-profile-body">
          <div class="sn-profile-yaxis" aria-hidden="true">
            <span>${yLabels[0]}</span>
            <span>${yLabels[1]}</span>
            <span>${yLabels[2]}</span>
          </div>
          <div class="sn-profile-plot" data-profile-key="route">
            <svg class="sn-profile-svg is-route" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${ariaLabel}">
              <defs>${defsParts.join('')}</defs>
              ${gridLines}
              ${bodyParts.join('')}
            </svg>
            <div class="sn-profile-cursor" aria-hidden="true"></div>
            <div class="sn-profile-dot" aria-hidden="true"></div>
          </div>
        </div>
        <div class="sn-profile-xaxis">
          <span>0 ft</span>
          <span>${escHtml(midLabel)}</span>
          <span>${escHtml(formatDist(totalSkiDist))} ski</span>
        </div>
        ${renderRadarLegendHtml(liftCount > 0)}
      </div>
    `;

    const model = {
      type: 'route',
      mode,
      W,
      H,
      padT,
      padB,
      drawH,
      minE,
      maxE,
      span,
      yMaxDeg,
      liftCount,
      totalSkiDist,
      legs: modelLegs,
      defaultReadoutHtml,
    };
    return { html, model };
  }

  function lookupProfileSample(model, frac) {
    if (!model) return null;
    const f = Math.max(0, Math.min(1, Number(frac) || 0));
    const yAtEle = (e) => model.padT + model.drawH - ((e - model.minE) / model.span) * model.drawH;
    const yAtDeg = (g) => model.padT + model.drawH - (Math.max(0, Math.min(model.yMaxDeg, g)) / model.yMaxDeg) * model.drawH;

    if (model.type === 'trail') {
      const n = model.grades.length;
      if (n === 0) return null;
      const pos = f * n;
      const segIdx = Math.min(n - 1, Math.floor(pos));
      const segT = pos - segIdx;
      const eleM = model.eles[segIdx] + (model.eles[segIdx + 1] - model.eles[segIdx]) * segT;
      const deg = model.grades[segIdx];
      const gradePct = Math.round(Math.tan((deg * Math.PI) / 180) * 100);
      const yPx = model.mode === 'grade' ? yAtDeg(deg) : yAtEle(eleM);
      return {
        kind: 'ski',
        xPct: f * 100,
        yPct: (yPx / model.H) * 100,
        eleM,
        distM: f * model.totalDistM,
        deg,
        gradePct,
        color: pitchToRadarColor(deg),
      };
    }

    if (model.type === 'route') {
      const legs = model.legs || [];
      if (legs.length === 0) return null;
      const x = f * model.W;
      let leg = legs[legs.length - 1];
      for (const candidate of legs) {
        if (x >= candidate.x0 && x <= candidate.x1) {
          leg = candidate;
          break;
        }
      }
      const localF = leg.x1 > leg.x0 ? Math.max(0, Math.min(1, (x - leg.x0) / (leg.x1 - leg.x0))) : 0;
      if (leg.kind === 'lift') {
        const eleM = leg.startEleM + (leg.endEleM - leg.startEleM) * localF;
        const yPx = model.mode === 'grade' ? model.padT + model.drawH * 0.5 : yAtEle(eleM);
        return {
          kind: 'lift',
          name: leg.name,
          xPct: f * 100,
          yPct: (yPx / model.H) * 100,
          eleM,
          startEleM: leg.startEleM,
          endEleM: leg.endEleM,
          distM: leg.skiDistBeforeM,
          distAlongRouteM: (leg.routeDistBeforeM || 0) + localF * (leg.distanceM || 0),
          color: 'var(--lift-red)',
        };
      }
      const n = leg.grades.length;
      if (n === 0) return null;
      const pos = localF * n;
      const segIdx = Math.min(n - 1, Math.floor(pos));
      const segT = pos - segIdx;
      const eleM = leg.eles[segIdx] + (leg.eles[segIdx + 1] - leg.eles[segIdx]) * segT;
      const deg = leg.grades[segIdx];
      const gradePct = Math.round(Math.tan((deg * Math.PI) / 180) * 100);
      const yPx = model.mode === 'grade' ? yAtDeg(deg) : yAtEle(eleM);
      const sd = Array.isArray(leg.sampleDistM) && leg.sampleDistM.length === leg.eles.length
        ? leg.sampleDistM[segIdx] + (leg.sampleDistM[segIdx + 1] - leg.sampleDistM[segIdx]) * segT
        : localF * leg.distanceM;
      return {
        kind: 'ski',
        name: leg.name,
        xPct: f * 100,
        yPct: (yPx / model.H) * 100,
        eleM,
        distM: leg.skiDistBeforeM + sd,
        distAlongRouteM: (leg.routeDistBeforeM || 0) + sd,
        deg,
        gradePct,
        color: pitchToRadarColor(deg),
      };
    }

    return null;
  }

  function routeAlongToXPct(model, alongRouteM) {
    if (!model || !Array.isArray(model.legs) || model.legs.length === 0) return 0;
    const target = Math.max(0, Number(alongRouteM) || 0);
    let acc = 0;
    for (let li = 0; li < model.legs.length; li++) {
      const leg = model.legs[li];
      const legDist = Math.max(0, Number(leg.distanceM || 0));
      const isLast = li === model.legs.length - 1;
      if (target <= acc + legDist || isLast) {
        const localM = Math.max(0, Math.min(legDist, target - acc));
        const segW = Math.max(0, leg.x1 - leg.x0);
        if (leg.kind === 'lift') {
          const frac = legDist > 0 ? localM / legDist : 0;
          return ((leg.x0 + frac * segW) / model.W) * 100;
        }
        const sd = leg.sampleDistM;
        if (Array.isArray(sd) && sd.length >= 2) {
          const maxIdx = sd.length - 1;
          let lo = 0;
          let hi = maxIdx;
          while (lo < hi - 1) {
            const mid = (lo + hi) >> 1;
            if (sd[mid] <= localM) lo = mid;
            else hi = mid;
          }
          const d0 = Number(sd[lo] || 0);
          const d1 = Number(sd[hi] || d0);
          const subF = d1 > d0 ? (localM - d0) / (d1 - d0) : 0;
          const x = leg.x0 + ((lo + subF) / Math.max(1, maxIdx)) * segW;
          return Math.max(0, Math.min(100, (x / model.W) * 100));
        }
        const frac = legDist > 0 ? localM / legDist : 0;
        return Math.max(0, Math.min(100, ((leg.x0 + frac * segW) / model.W) * 100));
      }
      acc += legDist;
    }
    return 100;
  }

  function buildNavProgressStrip(profileLegs) {
    if (!Array.isArray(profileLegs) || profileLegs.length === 0) return { svgHtml: '', model: null };
    const W = 320;
    const H = 38;
    const padT = 3;
    const padB = 3;
    const drawH = H - padT - padB;
    const liftPx = 22;
    const liftCount = profileLegs.filter((l) => l.kind === 'lift').length;
    const totalSkiDist = profileLegs
      .filter((l) => l.kind !== 'lift')
      .reduce((s, l) => s + Math.max(10, Number(l.distanceM || 0)), 0);
    const allEles = [];
    for (const l of profileLegs) {
      for (const e of l.elevationsM || []) allEles.push(Number(e));
    }
    if (allEles.length < 2) return { svgHtml: '', model: null };
    const minE = Math.min(...allEles);
    const maxE = Math.max(...allEles);
    const span = Math.max(20, maxE - minE);
    const yAtEle = (e) => padT + drawH - ((e - minE) / span) * drawH;
    const rawLiftW = liftCount * liftPx;
    const availSkiW = Math.max(60, W - rawLiftW);
    const rawWidths = profileLegs.map((leg) => (
      leg.kind === 'lift'
        ? liftPx
        : Math.max(8, (Math.max(10, Number(leg.distanceM || 0)) / Math.max(1, totalSkiDist)) * availSkiW)
    ));
    const rawTotalW = rawWidths.reduce((s, w) => s + w, 0) || W;
    const wScale = W / rawTotalW;
    let curX = 0;
    const defsParts = [];
    const bodyParts = [];
    const modelLegs = [];
    profileLegs.forEach((leg, legIdx) => {
      const w = rawWidths[legIdx] * wScale;
      const x0 = curX;
      const x1 = legIdx === profileLegs.length - 1 ? W : curX + w;
      const segW = Math.max(1, x1 - x0);
      curX = x1;
      const distM = Math.max(0, Number(leg.distanceM || 0));
      if (leg.kind === 'lift') {
        const sEle = Number(leg.startEleM != null ? leg.startEleM : minE);
        const eEle = Number(leg.endEleM != null ? leg.endEleM : minE);
        bodyParts.push(`<rect x="${x0.toFixed(1)}" y="0" width="${segW.toFixed(1)}" height="${H}" fill="var(--red-tint)"/>`);
        bodyParts.push(`<line x1="${x0.toFixed(1)}" y1="${yAtEle(sEle).toFixed(1)}" x2="${x1.toFixed(1)}" y2="${yAtEle(eEle).toFixed(1)}" stroke="var(--lift-red)" stroke-width="1.8" stroke-dasharray="3,2" vector-effect="non-scaling-stroke"/>`);
        modelLegs.push({ kind: 'lift', x0, x1, distanceM: distM, sampleDistM: [0, distM] });
        return;
      }
      const eles = Array.isArray(leg.elevationsM) && leg.elevationsM.length >= 2
        ? leg.elevationsM.map(Number)
        : [Number(leg.startEleM != null ? leg.startEleM : minE), Number(leg.endEleM != null ? leg.endEleM : minE)];
      const grades = Array.isArray(leg.gradesDeg) && leg.gradesDeg.length === eles.length - 1
        ? leg.gradesDeg.map(Number)
        : new Array(eles.length - 1).fill(0);
      const gradId = `sn-nav-radar-${legIdx}`;
      defsParts.push(`<linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="0" gradientUnits="objectBoundingBox">${buildGradientStops(grades)}</linearGradient>`);
      const linePts = eles.map((e, i) => `${(x0 + (i / Math.max(1, grades.length)) * segW).toFixed(1)},${yAtEle(e).toFixed(1)}`).join(' ');
      bodyParts.push(`<polygon points="${linePts} ${x1.toFixed(1)},${H} ${x0.toFixed(1)},${H}" fill="url(#${gradId})" fill-opacity="0.86"/>`);
      bodyParts.push(`<polyline points="${linePts}" fill="none" stroke="var(--text-primary)" stroke-width="1.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`);
      modelLegs.push({
        kind: 'ski',
        x0,
        x1,
        distanceM: distM,
        sampleDistM: Array.isArray(leg.sampleDistM) && leg.sampleDistM.length === eles.length
          ? leg.sampleDistM.map(Number)
          : eles.map((_, idx) => (idx / Math.max(1, eles.length - 1)) * distM),
      });
    });
    const svgHtml = `<svg class="sn-nav-progress-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><defs>${defsParts.join('')}</defs>${bodyParts.join('')}</svg>`;
    return { svgHtml, model: { W, H, legs: modelLegs } };
  }

  function haversineUiM(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = Math.PI / 180;
    const dp = (lat2 - lat1) * toRad;
    const dl = (lon2 - lon1) * toRad;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function interpolateCoordsAtFrac(coords, frac) {
    if (!Array.isArray(coords) || coords.length === 0) return null;
    if (coords.length === 1) return coords[0];
    const f = Math.max(0, Math.min(1, Number(frac) || 0));
    const segLens = [];
    let total = 0;
    for (let i = 1; i < coords.length; i++) {
      const d = haversineUiM(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
      segLens.push(d);
      total += d;
    }
    if (total <= 1e-6) return coords[0];
    const target = f * total;
    let acc = 0;
    for (let i = 0; i < segLens.length; i++) {
      if (target <= acc + segLens[i] || i === segLens.length - 1) {
        const t = segLens[i] > 1e-6 ? Math.max(0, Math.min(1, (target - acc) / segLens[i])) : 0;
        return [
          coords[i][0] + (coords[i + 1][0] - coords[i][0]) * t,
          coords[i][1] + (coords[i + 1][1] - coords[i][1]) * t,
        ];
      }
      acc += segLens[i];
    }
    return coords[coords.length - 1];
  }

  function interpolateRouteCoordsAtDist(routeGeoJson, distM) {
    if (!routeGeoJson || !Array.isArray(routeGeoJson.features)) return null;
    const pts = [];
    for (const f of routeGeoJson.features) {
      if (!f || !f.geometry || f.geometry.type !== 'LineString') continue;
      for (const c of f.geometry.coordinates || []) {
        const last = pts[pts.length - 1];
        if (!last || last[0] !== c[0] || last[1] !== c[1]) pts.push(c);
      }
    }
    if (pts.length === 0) return null;
    if (pts.length === 1) return pts[0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += haversineUiM(pts[i - 1][1], pts[i - 1][0], pts[i][1], pts[i][0]);
    }
    if (total <= 1e-6) return pts[0];
    return interpolateCoordsAtFrac(pts, Math.max(0, Math.min(1, (Number(distM) || 0) / total)));
  }

  const DIFF_RANK_UI = { green: 1, blue: 2, black: 3, double_black: 4 };

  function computeArrivalSuggestions(catalogItems, arrivalInfo, status, prefs, primaryLodgeId = 'poi:day-lodge') {
    if (!arrivalInfo || !Array.isArray(catalogItems)) return [];
    const closedTrails = new Set((status && status.closedTrailKeys) || []);
    const groomedTrails = new Set((status && status.groomedTrailKeys) || []);
    const maxRank = DIFF_RANK_UI[(prefs && prefs.maxDifficulty) || 'double_black'] || 4;
    const nearby = [];
    for (const item of catalogItems) {
      if (!item || item.kind !== 'trail') continue;
      const key = item.statusKey || item.id;
      if (closedTrails.has(key)) continue;
      if ((DIFF_RANK_UI[item.difficulty] || 2) > maxRank) continue;
      const d = haversineUiM(arrivalInfo.lat, arrivalInfo.lon, item.lat, item.lon);
      if (d <= 220) {
        nearby.push({
          kind: 'trail',
          id: item.id,
          name: item.name,
          difficulty: item.difficulty,
          isGroomed: groomedTrails.has(key),
          distM: d,
          destNodeId: item.bottomNodeId || item.routeNodeId,
          viaStop: { nodeId: item.routeNodeId, label: item.name, trailId: item.id },
        });
      }
    }
    nearby.sort((a, b) => (a.isGroomed !== b.isGroomed ? (a.isGroomed ? -1 : 1) : a.distM - b.distM));
    const showLodge = arrivalInfo.destinationNodeId !== primaryLodgeId;
    const out = nearby.slice(0, showLodge ? 2 : 3);
    if (showLodge) {
      out.push({
        kind: 'poi',
        id: primaryLodgeId,
        name: 'Back to Day Lodge',
        destNodeId: primaryLodgeId,
        viaStop: null,
      });
    }
    return out;
  }

  const LAYERS_TAB_ORDER = ['map', 'closures', 'history', 'flag'];
  const SEARCH_TAB_ORDER = ['all', 'lifts', 'trails', 'parks', 'places'];
  const SWIPE_EDGE_GUARD_PX = 28;
  const SWIPE_LOCK_THRESHOLD_PX = 12;
  const SWIPE_SNAP_PROGRESS = 0.36;
  const SWIPE_FLICK_VELOCITY = 0.45;
  const MAX_ANIMATED_DETAILS_DELTA_PX = 1200;

  function computeSheetDragDecision({ kind, detent, dy, velocity, moved, fromHandle } = {}) {
    if (!moved) {
      if (fromHandle !== false && (kind === 'place' || kind === 'directions')) {
        return { action: 'toggleDetent' };
      }
      return { action: 'snapBack' };
    }
    const d = Number(dy) || 0;
    const v = Number(velocity) || 0;
    if (kind === 'arrival' || detent === 'peek') {
      if (d > 68 || v > 0.45) return { action: 'dismiss' };
      if (kind !== 'arrival' && (d < -48 || v < -0.35)) return { action: 'expand' };
      return { action: 'snapBack' };
    }
    if (detent === 'half' || detent === 'expanded') {
      if (d > 140 && v > 0.7) return { action: 'dismiss' };
      if (d > 48 || v > 0.35) return { action: 'collapseToPeek' };
      return { action: 'snapBack' };
    }
    return { action: 'snapBack' };
  }

  function computeSwipeBackDecision({ dx, width, vx } = {}) {
    const w = Math.max(1, Number(width) || 360);
    const x = Number(dx) || 0;
    const v = Number(vx) || 0;
    const progress = Math.max(0, Math.min(1, x / w));
    const shouldClose = x > 0 && (progress > SWIPE_SNAP_PROGRESS || v > SWIPE_FLICK_VELOCITY);
    return { shouldClose, progress };
  }

  function hasDismissableLayer(st, uiFlags = {}) {
    const flags = uiFlags || {};
    if (flags.activeOverlay) return true;
    if (st && st.activeNav) return Boolean(flags.navStepsOpen);
    return Boolean(
      flags.navStepsOpen ||
      flags.previewOptionsOpen ||
      flags.previewDetent === 'expanded' ||
      flags.placeDetent === 'half' ||
      (st && (st.previewRoute || st.previewTarget || st.inspectedFeature || st.arrivalInfo)),
    );
  }

  function computeTabSlideDirection(order, fromTab, toTab) {
    if (!Array.isArray(order) || fromTab === toTab) return 'none';
    const fromIdx = order.indexOf(fromTab);
    const toIdx = order.indexOf(toTab);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return 'none';
    return toIdx > fromIdx ? 'next' : 'prev';
  }

  if (typeof module !== 'undefined' && module.exports && typeof window === 'undefined') {
    module.exports = {
      METERS_TO_FEET,
      RADAR_MAX_DEG,
      RADAR_STOPS,
      formatEleFt,
      formatVertFt,
      formatDist,
      pitchToRadarColor,
      buildTrailProfile,
      buildRouteProfile,
      lookupProfileSample,
      routeAlongToXPct,
      buildNavProgressStrip,
      interpolateCoordsAtFrac,
      interpolateRouteCoordsAtDist,
      computeArrivalSuggestions,
      computeSheetDragDecision,
      computeSwipeBackDecision,
      hasDismissableLayer,
      computeTabSlideDirection,
    };
    return;
  }

  const params = new URLSearchParams(window.location.search);
  const snapshotMode = params.get('snapshot') === '1';
  const uiDisabled = params.get('ui') === '0' || (snapshotMode && params.get('ui') !== '1');

  if (snapshotMode) {
    document.documentElement.setAttribute('data-motion', 'reduced');
  }

  if (uiDisabled) {
    document.documentElement.setAttribute('data-ui', 'off');
    window.SkiNavApp = { setCatalog() {}, applyState() {} };
    window.SkiNavUI = {
      handleBack: () => 'exit',
      onBackGesture: () => 'exit',
      openStateForTest() {},
    };
    return;
  }

  const I = globalThis.SkiNavIcons;
  const S = globalThis.SkiNavSearch;
  const uiRoot = document.getElementById('ui-root');
  if (!uiRoot) return;

  function prefersReducedMotion() {
    try {
      return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_e) {
      return false;
    }
  }

  function isInstantMotion() {
    return snapshotMode || prefersReducedMotion();
  }

  function ensureSlotLayers() {
    let stage = document.getElementById('sn-stage-layer');
    if (!stage || stage.parentNode !== uiRoot) {
      stage = document.createElement('div');
      stage.id = 'sn-stage-layer';
      uiRoot.appendChild(stage);
    }
    let overlay = document.getElementById('sn-overlay-layer');
    if (!overlay || overlay.parentNode !== uiRoot) {
      overlay = document.createElement('div');
      overlay.id = 'sn-overlay-layer';
      uiRoot.appendChild(overlay);
    }
    let toast = document.getElementById('sn-toast-layer');
    if (!toast || toast.parentNode !== uiRoot) {
      toast = document.createElement('div');
      toast.id = 'sn-toast-layer';
      uiRoot.appendChild(toast);
    }
    return { stageLayer: stage, overlayLayer: overlay, toastLayer: toast };
  }

  const { stageLayer, overlayLayer, toastLayer } = ensureSlotLayers();

  const ISSUE_TAGS = [
    { wire: 'flat', label: 'Flat / Traverse' },
    { wire: 'wrong_name', label: 'Wrong Name' },
    { wire: 'missing_junction', label: 'Missing Junction' },
    { wire: 'signage', label: 'Signage' },
    { wire: 'closed', label: 'Closed' },
    { wire: 'hazard', label: 'Hazard' },
    { wire: 'other', label: 'Other' },
  ];

  const DIFF_OPTIONS = [
    { wire: 'green', label: 'Easy' },
    { wire: 'blue', label: 'Blue' },
    { wire: 'black', label: 'Black' },
    { wire: 'double_black', label: '2× Black' },
  ];

  const PRIORITY_OPTIONS = [
    { name: 'FASTEST', label: 'Fastest' },
    { name: 'FEWEST_LIFTS', label: 'Fewest Lifts' },
    { name: 'EASIEST', label: 'Easiest' },
  ];

  const RIDER_OPTIONS = [
    { name: 'SKI', label: 'Skier' },
    { name: 'BOARD', label: 'Boarder' },
  ];

  const CROWD_OPTIONS = [
    { name: 'QUIET', label: 'Quiet' },
    { name: 'MODERATE', label: 'Moderate' },
    { name: 'BUSY', label: 'Busy' },
  ];

  const DIFF_DISPLAY = {
    green: 'Easy',
    blue: 'Blue',
    black: 'Black',
    double_black: '2× Black',
  };

  let catalog = {
    resortName: 'Bear Valley Mountain Resort',
    shortName: 'Bear Valley',
    primaryLodgePoiId: 'poi:day-lodge',
    items: [],
    startOptions: [{ nodeId: null, label: 'Auto (GPS / Day Lodge)' }],
  };
  let state = null;
  let activeOverlay = null; // null | 'search' | 'layers' | 'startPicker'
  let searchQuery = '';
  let searchCategory = 'all';
  let layersTab = 'map'; // 'map' | 'closures' | 'history' | 'flag'
  let placeDetent = 'peek'; // 'peek' | 'half'
  let previewDetent = 'peek'; // 'peek' | 'expanded'
  let previewOptionsOpen = false;
  let navStepsOpen = false;
  let followPaused = false;
  let bearingDeg = 202;
  let flagTag = 'flat';
  let flagNote = '';
  let workerUrlDraft = '';
  let workerUrlDirty = false;
  let lastSyncedTheme = null;
  let lastSyncedIs3d = null;
  let lastSyncedCompassMode = null;
  let lastStatusSig = '';
  let lastFlagsSig = '';
  let lastSelectedKey = '';
  let lastFittedRouteKey = '';
  let lastPaddingKey = '';
  let mapUnsub = null;
  let profileChartMode = 'altitude';
  let activeProfileModels = {};
  let searchMode = 'navigate'; // 'navigate' | 'pickVia'
  let searchGroomedOnly = false;
  let trailColorMode = (() => {
    try {
      const saved = window.localStorage.getItem('skinav.ui.trailColorMode');
      return saved === 'steepness' || saved === 'groomed' ? saved : 'difficulty';
    } catch (_e) {
      return 'difficulty';
    }
  })();
  const navStripCache = new Map();

  let mountedStageMode = null;
  let mountedOverlayKind = null;
  let mountedToastSig = '';
  let stageSeq = 0;
  let overlaySeq = 0;
  let lastCanGoBack = null;
  let navResizeObserver = null;
  let activeDragCleanup = null;
  let overlaySwipeCleanup = null;
  let activeBackGesture = null;
  let activeProfileScrubCount = 0;
  let pendingProfileScrubRender = false;
  let isOverlaySwipingBack = false;
  let pendingOverlayPatchDuringSwipe = false;
  let lastDismissedSheet = null; // { kind, untilMs, featureKey }

  function htmlToFragment(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = String(html || '').trim();
    return tpl.content;
  }

  function htmlToEl(html) {
    const frag = htmlToFragment(html);
    return frag.firstElementChild || null;
  }

  function setHtmlIfChanged(el, html) {
    if (!el) return false;
    if (el._lastHtml === html) return false;
    el._lastHtml = html;
    el.innerHTML = html;
    return true;
  }

  function getLiveOverlay(kind = null) {
    const sel = kind
      ? `.sn-overlay[data-overlay="${kind}"]:not([data-closing])`
      : '.sn-overlay:not([data-closing])';
    return overlayLayer.querySelector(sel);
  }

  function animateExitAndRemove(el, { edge, maxWaitMs = 220, stripIds = false, onDone = null } = {}) {
    if (!el || !el.parentNode) return Promise.resolve();
    if (stripIds) {
      if (el.id) el.removeAttribute('id');
      el.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
    }
    if (isInstantMotion()) {
      el.remove();
      if (onDone) onDone();
      return Promise.resolve();
    }
    if (el.hasAttribute('data-closing')) return Promise.resolve();
    el.setAttribute('data-closing', '');
    if (edge === 'left' || edge === 'right') {
      el.setAttribute('data-closing-edge', edge);
    }
    el.style.pointerEvents = 'none';
    void el.offsetWidth;

    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (timerId) clearTimeout(timerId);
        if (el.parentNode && el.hasAttribute('data-closing')) {
          el.remove();
        }
        if (onDone) onDone();
        resolve();
      };
      const timerId = setTimeout(finish, maxWaitMs);
      try {
        const anims = typeof el.getAnimations === 'function' ? el.getAnimations() : [];
        if (anims && anims.length > 0) {
          Promise.allSettled(anims.map((a) => a.finished)).then(finish);
        }
      } catch (_e) {
        // Fallback to timerId
      }
    });
  }

  function animateCollapsiblePanel(hostEl, panelEl, expand, { onDone = null } = {}) {
    if (!hostEl || !panelEl) return;
    if (panelEl._panelAnim) {
      try { panelEl._panelAnim.cancel(); } catch (_e) {}
      panelEl._panelAnim = null;
    }
    panelEl.style.overflow = '';

    const canAnimate = !isInstantMotion() && typeof panelEl.animate === 'function';
    if (!canAnimate) {
      panelEl._collapsing = false;
      if (expand) {
        if (panelEl.parentNode !== hostEl) hostEl.appendChild(panelEl);
      } else if (panelEl.parentNode) {
        panelEl.remove();
      }
      if (onDone) onDone(expand);
      return;
    }

    if (expand) {
      panelEl._collapsing = false;
      const wasAttached = panelEl.parentNode === hostEl;
      const startH = wasAttached ? (panelEl.offsetHeight || 0) : 0;
      const startOpacity = wasAttached ? 1 : 0;
      if (!wasAttached) hostEl.appendChild(panelEl);
      const endH = Math.max(panelEl.offsetHeight || 0, startH);
      if (endH <= startH + 1 || endH - startH > MAX_ANIMATED_DETAILS_DELTA_PX) {
        if (onDone) onDone(true);
        return;
      }
      const cs = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(panelEl) : null;
      panelEl.style.overflow = 'hidden';
      const startFrame = wasAttached
        ? { height: `${startH}px`, opacity: startOpacity }
        : {
            height: '0px',
            paddingTop: '0px',
            paddingBottom: '0px',
            marginTop: '0px',
            marginBottom: '0px',
            borderTopWidth: '0px',
            borderBottomWidth: '0px',
            opacity: 0,
          };
      const endFrame = wasAttached
        ? { height: `${endH}px`, opacity: 1 }
        : {
            height: `${endH}px`,
            paddingTop: (cs && cs.paddingTop) || '0px',
            paddingBottom: (cs && cs.paddingBottom) || '0px',
            marginTop: (cs && cs.marginTop) || '0px',
            marginBottom: (cs && cs.marginBottom) || '0px',
            borderTopWidth: (cs && cs.borderTopWidth) || '0px',
            borderBottomWidth: (cs && cs.borderBottomWidth) || '0px',
            opacity: 1,
          };
      const anim = panelEl.animate([startFrame, endFrame], {
        duration: 170,
        easing: 'cubic-bezier(0.2, 0, 0, 1)',
      });
      panelEl._panelAnim = anim;
      anim.onfinish = () => {
        if (panelEl._panelAnim === anim) {
          panelEl._panelAnim = null;
          panelEl.style.overflow = '';
        }
        if (onDone) onDone(true);
      };
      anim.oncancel = () => {
        if (panelEl._panelAnim === anim) {
          panelEl._panelAnim = null;
          panelEl.style.overflow = '';
        }
      };
    } else {
      if (panelEl.parentNode !== hostEl) {
        if (onDone) onDone(false);
        return;
      }
      panelEl._collapsing = true;
      const startH = panelEl.offsetHeight || 0;
      if (startH <= 1 || startH > MAX_ANIMATED_DETAILS_DELTA_PX) {
        panelEl._collapsing = false;
        panelEl.remove();
        if (onDone) onDone(false);
        return;
      }
      const cs = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(panelEl) : null;
      panelEl.style.overflow = 'hidden';
      const anim = panelEl.animate(
        [
          {
            height: `${startH}px`,
            paddingTop: (cs && cs.paddingTop) || '0px',
            paddingBottom: (cs && cs.paddingBottom) || '0px',
            marginTop: (cs && cs.marginTop) || '0px',
            marginBottom: (cs && cs.marginBottom) || '0px',
            borderTopWidth: (cs && cs.borderTopWidth) || '0px',
            borderBottomWidth: (cs && cs.borderBottomWidth) || '0px',
            opacity: 1,
          },
          {
            height: '0px',
            paddingTop: '0px',
            paddingBottom: '0px',
            marginTop: '0px',
            marginBottom: '0px',
            borderTopWidth: '0px',
            borderBottomWidth: '0px',
            opacity: 0,
          },
        ],
        { duration: 145, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
      );
      panelEl._panelAnim = anim;
      anim.onfinish = () => {
        if (panelEl._panelAnim === anim) {
          panelEl._panelAnim = null;
          panelEl._collapsing = false;
          panelEl.style.overflow = '';
        }
        if (panelEl.parentNode === hostEl) panelEl.remove();
        if (onDone) onDone(false);
      };
      anim.oncancel = () => {
        if (panelEl._panelAnim === anim) {
          panelEl._panelAnim = null;
          panelEl._collapsing = false;
          panelEl.style.overflow = '';
        }
      };
    }
  }

  function animateHeightResize(
    el,
    mutateFn,
    { expand = true, openDuration = 200, closeDuration = 170, onDone = null } = {},
  ) {
    if (!el || typeof mutateFn !== 'function') return;
    if (el._resizeAnim) {
      try { el._resizeAnim.cancel(); } catch (_e) {}
      el._resizeAnim = null;
    }
    const canAnimate = !isInstantMotion() && typeof el.animate === 'function';
    if (!canAnimate) {
      mutateFn();
      if (onDone) onDone();
      return;
    }
    const startH = el.offsetHeight || 0;
    mutateFn();
    const endH = el.offsetHeight || 0;
    if (
      startH <= 0 ||
      endH <= 0 ||
      Math.abs(endH - startH) <= 1 ||
      Math.abs(endH - startH) > MAX_ANIMATED_DETAILS_DELTA_PX
    ) {
      if (onDone) onDone();
      return;
    }
    el.style.overflow = 'hidden';
    const anim = el.animate(
      [{ height: `${startH}px` }, { height: `${endH}px` }],
      { duration: expand ? openDuration : closeDuration, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
    );
    el._resizeAnim = anim;
    anim.onfinish = () => {
      if (el._resizeAnim === anim) {
        el._resizeAnim = null;
        el.style.overflow = '';
      }
      if (onDone) onDone();
    };
    anim.oncancel = () => {
      if (el._resizeAnim === anim) {
        el._resizeAnim = null;
        el.style.overflow = '';
      }
    };
  }

  function applyTabSlideAnimation(panelEl, direction) {
    if (!panelEl) return;
    panelEl.classList.remove('sn-panel-enter-next', 'sn-panel-enter-prev');
    if (isInstantMotion() || direction === 'none') return;
    void panelEl.offsetWidth;
    panelEl.classList.add(direction === 'next' ? 'sn-panel-enter-next' : 'sn-panel-enter-prev');
  }

  function syncCanGoBack() {
    const canGoBack = hasDismissableLayer(state, {
      activeOverlay,
      navStepsOpen,
      previewOptionsOpen,
      previewDetent,
      placeDetent,
    });
    if (canGoBack !== lastCanGoBack) {
      lastCanGoBack = canGoBack;
      send({ type: 'setCanGoBack', canGoBack });
    }
  }

  function statusLabelUi(opStatus, isOpen) {
    switch (opStatus) {
      case 'on_hold': return 'On Hold';
      case 'delayed': return 'Delayed';
      case 'scheduled': return 'Scheduled';
      case 'closed': return 'Closed';
      case 'open': return 'Open';
      default: return isOpen ? 'Open' : 'Closed';
    }
  }

  function send(msg) {
    if (window.SkiNavBridge && typeof window.SkiNavBridge.postMessage === 'function') {
      try {
        window.SkiNavBridge.postMessage(JSON.stringify(msg));
      } catch (_err) {
        // Ignore bridge send failures during teardown
      }
    }
  }

  function haptic(kind = 'tick') {
    send({ type: 'haptic', kind });
  }

  function cssInset(name) {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const n = parseFloat(raw);
    return Number.isFinite(n) ? n : 0;
  }

  function formatEtaMin(sec) {
    const mins = Math.max(1, Math.round((Number(sec) || 0) / 60));
    return `~${mins} min`;
  }

  function formatRelativeTime(epochMs) {
    if (!epochMs) return 'Offline';
    const diffMin = Math.max(0, Math.round((Date.now() - epochMs) / 60000));
    if (diffMin < 1) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    const hrs = Math.round(diffMin / 60);
    return `${hrs}h ago`;
  }

  function isSheetDismissedRecently(kind) {
    if (!lastDismissedSheet) return false;
    if (Date.now() >= lastDismissedSheet.untilMs) {
      lastDismissedSheet = null;
      return false;
    }
    if (lastDismissedSheet.kind !== kind) return false;
    if (kind === 'place' && state && state.inspectedFeature) {
      const fKey = `${state.inspectedFeature.kind}:${state.inspectedFeature.id}`;
      if (lastDismissedSheet.featureKey && fKey !== lastDismissedSheet.featureKey) {
        lastDismissedSheet = null;
        return false;
      }
    }
    return true;
  }

  function currentScreenMode() {
    if (state && state.activeNav) return 'activeNav';
    if (state && (state.previewRoute || state.previewTarget) && !isSheetDismissedRecently('directions')) return 'directions';
    if (state && state.inspectedFeature && !isSheetDismissedRecently('place')) return 'place';
    if (state && state.arrivalInfo && !isSheetDismissedRecently('arrival')) return 'arrival';
    return 'explore';
  }

  function getStatusPillInfo() {
    const st = (state && state.status) || {};
    const total = Number(st.totalLifts || 0) || catalog.items.filter((x) => x.kind === 'lift').length || 9;
    const open = typeof st.openLifts === 'number' ? st.openLifts : total;
    const freshness = st.freshness || 'NONE';
    if (freshness === 'FRESH') {
      return { dotClass: 'is-fresh', label: `${open}/${total}`, open, total };
    }
    if (freshness === 'STALE') {
      return { dotClass: 'is-stale', label: 'Stale', open, total };
    }
    return { dotClass: 'is-off', label: 'Offline', open, total };
  }

  function itemIconHtml(item) {
    if (item.kind === 'lift') return `<span class="sn-row-icon is-lift">${I.lift(19)}</span>`;
    if (item.kind === 'park') return `<span class="sn-row-icon is-park">${I.park(19)}</span>`;
    if (item.kind === 'poi') {
      if (item.category === 'patrol' || item.category === 'restroom') {
        return `<span class="sn-row-icon is-patrol">${I.patrol(19)}</span>`;
      }
      return `<span class="sn-row-icon">${I.lodge(19)}</span>`;
    }
    return `<span class="sn-row-icon">${I.diffIcon(item.difficulty, 16) || I.trail(18)}</span>`;
  }

  function ensureMapSubscription() {
    if (mapUnsub || !window.SkiNavMap || typeof window.SkiNavMap.onEvent !== 'function') return;
    mapUnsub = window.SkiNavMap.onEvent((ev) => {
      if (!ev || !ev.type) return;
      if (ev.type === 'cameraState' && Number.isFinite(ev.bearing)) {
        bearingDeg = ev.bearing;
        const wrap = uiRoot.querySelector('.sn-compass-wrap');
        if (wrap) {
          wrap.style.transform = `rotate(${-bearingDeg}deg)`;
        }
      } else if (ev.type === 'followChanged') {
        const nextPaused = Boolean(ev.paused);
        if (nextPaused !== followPaused) {
          followPaused = nextPaused;
          render();
        }
      } else if (ev.type === 'selectAlternate' && Number.isFinite(Number(ev.idx))) {
        haptic('tick');
        send({ type: 'selectAlternate', idx: Number(ev.idx) });
      } else if (ev.type === 'ready') {
        lastSyncedTheme = null;
        lastSyncedIs3d = null;
        lastSyncedCompassMode = null;
        lastStatusSig = '';
        lastFlagsSig = '';
        lastSelectedKey = '';
        lastFittedRouteKey = '';
        lastPaddingKey = '';
        syncMapFromState();
      }
    });
  }

  function computeSettledPadding() {
    const topInset = cssInset('--android-inset-top');
    const bottomInset = cssInset('--android-inset-bottom');
    const vh = window.innerHeight || 800;
    const mode = currentScreenMode();
    if (mode === 'activeNav') {
      return {
        top: Math.round(topInset + 132),
        bottom: Math.round(bottomInset + (navStepsOpen ? vh * 0.50 : 148)),
        left: 0,
        right: 0,
      };
    }
    if (mode === 'directions') {
      return {
        top: Math.round(topInset + (previewOptionsOpen ? 304 : 134)),
        bottom: Math.round(bottomInset + (previewDetent === 'expanded' ? vh * 0.58 : 216)),
        left: 0,
        right: 0,
      };
    }
    if (mode === 'place') {
      return {
        top: Math.round(topInset + 72),
        bottom: Math.round(bottomInset + (placeDetent === 'half' ? vh * 0.50 : 254)),
        left: 0,
        right: 0,
      };
    }
    if (mode === 'arrival') {
      return {
        top: Math.round(topInset + 72),
        bottom: Math.round(bottomInset + 260),
        left: 0,
        right: 0,
      };
    }
    return {
      top: Math.round(topInset + 116),
      bottom: Math.round(bottomInset + 86),
      left: 0,
      right: 0,
    };
  }

  function applySettledPadding(force = false) {
    if (!window.SkiNavMap || typeof window.SkiNavMap.setPadding !== 'function') return;
    if (activeOverlay !== null) return;
    const pad = computeSettledPadding();
    const key = `${pad.top},${pad.bottom},${pad.left},${pad.right}`;
    if (!force && key === lastPaddingKey) return;
    lastPaddingKey = key;
    window.SkiNavMap.setPadding(pad);
  }

  function syncMapFromState() {
    ensureMapSubscription();
    if (!state || !window.SkiNavMap) return;

    const theme = state.theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    if (theme !== lastSyncedTheme) {
      lastSyncedTheme = theme;
      window.SkiNavMap.setTheme(theme);
      send({ type: 'syncSystemBars', isDark: theme === 'dark' });
    }

    if (typeof state.is3dView === 'boolean' && state.is3dView !== lastSyncedIs3d) {
      lastSyncedIs3d = state.is3dView;
      window.SkiNavMap.set3d(state.is3dView);
    }

    const cm = state.compassMode || 'RESORT_UP';
    if (cm !== lastSyncedCompassMode) {
      const hadPrev = lastSyncedCompassMode !== null;
      lastSyncedCompassMode = cm;
      if (hadPrev && typeof window.SkiNavMap.setCompassMode === 'function') {
        window.SkiNavMap.setCompassMode(cm);
      }
    }

    const st = state.status || {};
    const prefs = state.prefs || {};
    const closedTrails = Array.isArray(st.closedTrailKeys) ? st.closedTrailKeys : [];
    const closedLifts = Array.isArray(st.closedLiftKeys) ? st.closedLiftKeys : [];
    const groomedTrails = Array.isArray(st.groomedTrailKeys) ? st.groomedTrailKeys : [];
    const statusSig = `${closedTrails.join(',')}|${closedLifts.join(',')}|${groomedTrails.join(',')}|${Boolean(prefs.allowVillageSide)}`;
    if (statusSig !== lastStatusSig) {
      lastStatusSig = statusSig;
      window.SkiNavMap.setStatus(closedTrails, closedLifts, Boolean(prefs.allowVillageSide), groomedTrails);
    }
    const mode = currentScreenMode();
    if (typeof window.SkiNavMap.setTrailColorMode === 'function') {
      const effColorMode = (mode === 'directions' || mode === 'activeNav')
        ? 'difficulty'
        : (trailColorMode === 'groomed' && st.freshness !== 'FRESH' ? 'difficulty' : trailColorMode);
      window.SkiNavMap.setTrailColorMode(effColorMode);
    }

    const flagsFc = state.flagsGeoJson || { type: 'FeatureCollection', features: [] };
    const flagsSig = `${(flagsFc.features || []).length}:${(state.issueFlags || []).map((f) => f.id).join(',')}`;
    if (flagsSig !== lastFlagsSig) {
      lastFlagsSig = flagsSig;
      window.SkiNavMap.setFlags(flagsFc);
    }

    window.SkiNavMap.setGps(state.gpsFix || null, state.compassMode === 'HEADING_UP', Boolean(state.activeNav));

    if (mode === 'place' && state.inspectedFeature && Number.isFinite(state.inspectedFeature.lon) && Number.isFinite(state.inspectedFeature.lat)) {
      const f = state.inspectedFeature;
      const selKey = `${f.kind}:${f.id}:${f.lon}:${f.lat}`;
      if (selKey !== lastSelectedKey) {
        lastSelectedKey = selKey;
        if (typeof window.SkiNavMap.setSelection === 'function') {
          window.SkiNavMap.setSelection(f.lon, f.lat);
        }
        applySettledPadding(true);
        if (typeof window.SkiNavMap.focusPoint === 'function') {
          window.SkiNavMap.focusPoint(f.lon, f.lat, 15.2);
        }
      }
    } else if (lastSelectedKey !== '') {
      lastSelectedKey = '';
      if (typeof window.SkiNavMap.clearSelection === 'function') {
        window.SkiNavMap.clearSelection();
      }
    }

    const activeRoute = state.activeNav && state.activeNav.route
      ? state.activeNav.route
      : state.previewRoute || null;
    window.SkiNavMap.setRoute(activeRoute && activeRoute.routeGeoJson ? activeRoute.routeGeoJson : null);
    if (typeof window.SkiNavMap.setAltRoutes === 'function') {
      window.SkiNavMap.setAltRoutes(mode === 'directions' && state.altRouteGeoJson ? state.altRouteGeoJson : null);
    }

    applySettledPadding(false);

    if (mode === 'directions' && state.previewRoute && state.previewRoute.bounds) {
      const r = state.previewRoute;
      const rKey = `${r.startNodeId}|${r.destinationNodeId}`;
      if (rKey !== lastFittedRouteKey) {
        lastFittedRouteKey = rKey;
        applySettledPadding(true);
        window.SkiNavMap.fitRoute(r.bounds, { top: 24, bottom: 24, left: 20, right: 64 });
      }
    } else if (!state.previewRoute) {
      lastFittedRouteKey = '';
    }
  }

  function renderRoutingPrefsGroupsHtml(prefs, opts = {}) {
    const includeVillageSide = Boolean(opts.includeVillageSide);
    return `
      <div class="sn-opt-group">
        <div class="sn-opt-label">Rider</div>
        <div class="sn-seg-row">
          ${RIDER_OPTIONS.map((rd) => `<button type="button" class="sn-seg-btn ${(prefs.riderMode || 'SKI') === rd.name ? 'is-active' : ''}" data-act="pref-rider" data-val="${rd.name}">${rd.label}</button>`).join('')}
        </div>
      </div>
      <div class="sn-opt-group">
        <div class="sn-opt-label">Max difficulty</div>
        <div class="sn-seg-row">
          ${DIFF_OPTIONS.map((d) => `<button type="button" class="sn-seg-btn ${(prefs.maxDifficulty || 'double_black') === d.wire ? 'is-active' : ''}" data-act="pref-diff" data-val="${d.wire}">${I.diffIcon(d.wire, 12)}<span>${d.label}</span></button>`).join('')}
        </div>
      </div>
      <div class="sn-opt-group">
        <div class="sn-opt-label">${includeVillageSide ? 'Avoid & access' : 'Avoid'}</div>
        <div class="sn-seg-row">
          <button type="button" class="sn-seg-btn ${prefs.avoidMoguls ? 'is-active' : ''}" data-act="pref-toggle" data-key="avoidMoguls">Moguls</button>
          <button type="button" class="sn-seg-btn ${prefs.avoidGlades ? 'is-active' : ''}" data-act="pref-toggle" data-key="avoidGlades">Glades</button>
          <button type="button" class="sn-seg-btn ${prefs.avoidBowls ? 'is-active' : ''}" data-act="pref-toggle" data-key="avoidBowls">Bowls</button>
          ${includeVillageSide ? `<button type="button" class="sn-seg-btn ${prefs.allowVillageSide ? 'is-active' : ''}" data-act="pref-toggle" data-key="allowVillageSide">Village Side</button>` : ''}
        </div>
      </div>
      <div class="sn-opt-group">
        <div class="sn-opt-label">Prefer</div>
        <div class="sn-seg-row">
          ${PRIORITY_OPTIONS.map((p) => `<button type="button" class="sn-seg-btn ${prefs.priority === p.name ? 'is-active' : ''}" data-act="pref-priority" data-val="${p.name}">${p.label}</button>`).join('')}
        </div>
      </div>
    `;
  }

  function renderRightRailInnerHtml() {
    const is3d = state ? Boolean(state.is3dView) : true;
    const cm = (state && state.compassMode) || 'RESORT_UP';
    const compassBadge = cm === 'HEADING_UP' ? 'HDG' : cm === 'NORTH_UP' ? 'N' : '';
    const maxDiff = (state && state.prefs && state.prefs.maxDifficulty) || 'double_black';
    const shortLabels = { green: 'Easy', blue: 'Blue', black: 'Blk', double_black: '2×' };
    const diffShort = shortLabels[maxDiff] || '2×';
    return `
      <button type="button" class="sn-rail-btn sn-diff-rail-btn ${maxDiff !== 'double_black' ? 'is-active' : ''}" data-act="open-layers" aria-label="Difficulty and routing options: ${escHtml(DIFF_DISPLAY[maxDiff] || maxDiff)}">
        ${I.diffIcon(maxDiff, 17)}
        <span class="sn-rail-sub">${escHtml(diffShort)}</span>
      </button>
      <button type="button" class="sn-rail-btn" data-act="open-layers" aria-label="Layers and resort tools">${I.layers(20)}</button>
      <button type="button" class="sn-rail-btn sn-compass-btn ${cm === 'HEADING_UP' ? 'is-active' : ''}" data-act="cycle-compass" aria-label="Compass mode: ${escHtml(cm)}">
        <span class="sn-compass-wrap">${I.compassNeedle(22)}</span>
        ${compassBadge ? `<span class="sn-compass-badge">${escHtml(compassBadge)}</span>` : ''}
      </button>
      <button type="button" class="sn-rail-btn sn-mode-btn ${is3d ? 'is-active' : ''}" data-act="toggle-3d" aria-label="Toggle 3D terrain">${is3d ? '3D' : '2D'}</button>
      <button type="button" class="sn-rail-btn" data-act="locate" aria-label="Locate">${I.locate(20)}</button>
    `;
  }

  function applyBearingToRail(railEl) {
    if (!railEl) return;
    const wrap = railEl.querySelector('.sn-compass-wrap');
    if (wrap) wrap.style.transform = `rotate(${-bearingDeg}deg)`;
  }

  function renderRightRail(extraClass = '') {
    return `<div class="sn-right-rail ${extraClass}">${renderRightRailInnerHtml()}</div>`;
  }

  function renderMapRadarLegendHtml() {
    return `
      <div class="sn-map-radar-legend" aria-label="Trail steepness color scale">
        <div class="sn-radar-bar" aria-hidden="true"></div>
        <div class="sn-radar-ticks"><span>0°</span><span>10°</span><span>20°</span><span>30°</span><span>40°+</span></div>
      </div>
    `;
  }

  function renderExplore() {
    const status = getStatusPillInfo();
    const shortName = escHtml(catalog.shortName || 'Bear Valley');
    return `
      <div class="sn-top-stack">
        <div class="sn-search-pill">
          <button type="button" class="sn-search-pill-trigger" data-act="open-search" data-cat="all" aria-label="Search resort">
            ${I.search(20)}
            <span class="sn-search-placeholder">Search ${shortName}…</span>
          </button>
          <button type="button" class="sn-status-chip" data-act="open-status" aria-label="Resort lift status">
            <span class="sn-dot ${status.dotClass}"></span>
            <span data-status-label>${escHtml(status.label)}</span>
          </button>
        </div>
        <div class="sn-chip-row" role="group" aria-label="Quick categories">
          <button type="button" class="sn-cat-chip is-lifts" data-act="open-search" data-cat="lifts">${I.lift(15)}<span data-lifts-chip-label>Lifts ${status.open}/${status.total}</span></button>
          <button type="button" class="sn-cat-chip is-parks" data-act="open-search" data-cat="parks">${I.park(15)}<span>Parks</span></button>
          <button type="button" class="sn-cat-chip" data-act="open-search" data-cat="lodge">${I.lodge(15)}<span>Lodge</span></button>
          <button type="button" class="sn-cat-chip is-patrol" data-act="open-search" data-cat="patrol_wc">${I.patrol(15)}<span>Patrol/WC</span></button>
        </div>
      </div>
      ${renderRightRail()}
      ${trailColorMode === 'steepness' ? renderMapRadarLegendHtml() : ''}
      <div class="sn-bottom-bar">
        <button type="button" class="sn-cta-secondary" data-act="back-to-lodge">${I.lodge(19)}<span>Back to Lodge</span></button>
        <button type="button" class="sn-cta-primary" data-act="open-search" data-cat="all">${I.directions(20)}<span>Directions</span></button>
      </div>
    `;
  }

  function renderPlaceSheetContentHtml(f) {
    const hasFreshGps = Boolean(state && state.hasFreshInResortGps);
    const badgeParts = [];
    if (f.difficulty) {
      badgeParts.push(`<span class="sn-badge">${I.diffIcon(f.difficulty, 12)}<span>${escHtml(DIFF_DISPLAY[f.difficulty] || f.badgeLabel || f.difficulty)}</span></span>`);
    } else if (f.kind === 'park') {
      badgeParts.push(`<span class="sn-badge is-park">Terrain Park</span>`);
    } else if (f.badgeLabel) {
      badgeParts.push(`<span class="sn-badge">${escHtml(f.badgeLabel)}</span>`);
    }
    if (f.statusKey) {
      const sCls = !f.isOpen ? 'is-closed' : (f.operatingStatus === 'delayed' || f.operatingStatus === 'scheduled' ? 'is-warn' : 'is-open');
      badgeParts.push(`<span class="sn-badge ${sCls}">${escHtml(statusLabelUi(f.operatingStatus, f.isOpen))}</span>`);
    }
    if (f.isGroomed) {
      badgeParts.push(`<span class="sn-badge is-groomed">Groomed</span>`);
    }
    if (f.isCatTrack) {
      badgeParts.push(`<span class="sn-badge is-warn">Cat track</span>`);
    }
    if (f.isNarrow) {
      badgeParts.push(`<span class="sn-badge">Narrow</span>`);
    }

    let statsHtml = '';
    if (f.kind === 'trail' && Number.isFinite(Number(f.lengthM)) && Number(f.lengthM) > 0) {
      const flatPart = Number(f.flatM || 0) >= 40
        ? ` · <span class="sn-flat-warn">flat ${escHtml(formatDist(f.flatM))}</span>`
        : '';
      statsHtml = `<div class="sn-terrain-stats">${escHtml(formatVertFt(f.verticalM || 0))} vert · ${escHtml(formatDist(f.lengthM))} · avg ${Number(f.avgGradeDeg || 0).toFixed(0)}° · max ${Number(f.maxGradeDeg || 0).toFixed(0)}°${flatPart}</div>`;
    } else if (f.kind === 'lift' && Number.isFinite(Number(f.verticalM))) {
      const mins = Math.max(1, Math.round((Number(f.durationSec || 0)) / 60));
      statsHtml = `<div class="sn-terrain-stats">${escHtml(formatVertFt(f.verticalM || 0))} vert · ~${mins} min</div>`;
    }
    const trailBuilt = f.kind === 'trail' && f.profile ? buildTrailProfile(f.profile, profileChartMode) : { html: '', model: null };
    if (trailBuilt.model) activeProfileModels.trail = trailBuilt.model;
    else delete activeProfileModels.trail;
    const sparkHtml = trailBuilt.html;

    return `
      <div class="sn-sheet-header">
        <div style="min-width:0;flex:1">
          <div class="sn-row-badges" style="margin-bottom:6px">${badgeParts.join('')}</div>
          <h2 class="sn-sheet-title">${escHtml(f.title)}</h2>
          ${f.subtitle ? `<p class="sn-sheet-sub">${escHtml(f.subtitle)}</p>` : ''}
          ${statsHtml}
          ${f.note ? `<div class="sn-place-note">${escHtml(f.note)}</div>` : ''}
          ${f.routeLabel ? `<div class="sn-route-target">Routes to ${escHtml(f.routeLabel)}</div>` : ''}
        </div>
        <button type="button" class="sn-icon-btn" data-act="dismiss-inspect" aria-label="Close place sheet">${I.close(20)}</button>
      </div>
      ${sparkHtml}
      ${f.reason ? `<div class="sn-notice ${!f.isOpen ? 'is-danger' : ''}">${I.warning(17)}<span>${escHtml(f.reason)}</span></div>` : ''}
      ${f.exceedsDifficultyFilter ? `<div class="sn-notice">${I.warning(17)}<span>Above your current difficulty filter (${escHtml(DIFF_DISPLAY[(state.prefs && state.prefs.maxDifficulty) || 'double_black'] || '')}). Routing may skip this run unless you raise the cap.</span></div>` : ''}
      <div class="sn-sheet-actions">
        <button type="button" class="sn-btn is-primary is-lg" data-act="preview-route">${I.directions(19)}<span>Directions</span></button>
        ${f.kind === 'trail' ? `<button type="button" class="sn-btn is-lg" data-act="ski-full-run" ${!f.isOpen ? 'disabled' : ''}>Ski run</button>` : ''}
        ${hasFreshGps ? `<button type="button" class="sn-btn is-lg" data-act="place-start">Start</button>` : ''}
        ${f.statusKey ? `<button type="button" class="sn-btn ${f.isOpen ? 'is-danger' : ''}" data-act="toggle-inspected-closed">${f.isOpen ? 'Mark Closed' : 'Mark Open'}</button>` : ''}
        <button type="button" class="sn-btn" data-act="open-flag">${I.flag(17)}<span>Flag</span></button>
      </div>
    `;
  }

  function renderPlaceSheet() {
    const f = state && state.inspectedFeature;
    if (!f) return '';
    return `
      <section class="sn-sheet ${placeDetent === 'half' ? 'is-half' : ''}" data-sheet="place" data-feature-key="${escHtml(`${f.kind}:${f.id}`)}" aria-label="${escHtml(f.title)}">
        <div class="sn-sheet-handle" data-handle="place" role="button" tabindex="0" aria-label="Expand or collapse place sheet"></div>
        <div class="sn-sheet-content">
          ${renderPlaceSheetContentHtml(f)}
        </div>
      </section>
    `;
  }

  function renderStepsListHtml(steps) {
    if (!Array.isArray(steps) || steps.length === 0) return '';
    return `
      <div class="sn-steps-list">
        ${steps.map((step, idx) => {
          const icoCls = step.action === 'BOARD_LIFT' ? 'is-lift' : step.action === 'ARRIVE' ? 'is-arrive' : '';
          return `
            <button type="button" class="sn-step-row" data-act="focus-step" data-step-idx="${idx}">
              <span class="sn-step-ico ${icoCls}">${I.navArrow(step.action, 20)}</span>
              <span class="sn-step-body">
                <div class="sn-step-title">${escHtml(step.title)}</div>
                <div class="sn-step-sub">${escHtml(step.subtitle || '')}</div>
              </span>
              <span class="sn-step-dist">${step.distanceM > 0 ? escHtml(formatDist(step.distanceM)) : ''}</span>
            </button>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderDirectionsOptionsPanelInnerHtml(prefs) {
    return `
      ${renderRoutingPrefsGroupsHtml(prefs, { includeVillageSide: true })}
      <div class="sn-opt-group">
        <div class="sn-opt-label">Lift queues</div>
        <div class="sn-seg-row">
          ${CROWD_OPTIONS.map((c) => `<button type="button" class="sn-seg-btn ${prefs.crowdLevel === c.name ? 'is-active' : ''}" data-act="pref-crowd" data-val="${c.name}">${c.label}</button>`).join('')}
        </div>
      </div>
    `;
  }

  function renderDirectionsFieldsHtml() {
    const r = state && state.previewRoute;
    const tgt = state && state.previewTarget;
    const viaStop = (r && r.viaStop) || (tgt && tgt.viaStop) || null;
    const destLabel = (r && r.destinationLabel) || (tgt && tgt.destLabel) || '';
    const startVal = (state && state.customStartNodeId ? state.customStartLabel : (r && r.startLabel)) || (state && state.customStartLabel) || 'Auto (Day Lodge)';
    const viaRowHtml = viaStop
      ? `
        <div class="sn-dir-field sn-dir-via-row">
          <span class="sn-dir-label">Via</span>
          <span class="sn-dir-value">${escHtml(viaStop.label)}</span>
          <button type="button" class="sn-via-clear" data-act="clear-via" aria-label="Remove stop">${I.close(14)}</button>
        </div>
      `
      : '';
    return `
      <button type="button" class="sn-dir-field is-btn" data-act="open-start-picker" aria-label="Change start point">
        <span class="sn-dir-label">From</span>
        <span class="sn-dir-value">${escHtml(startVal)}</span>
        ${I.chevronDown(16)}
      </button>
      ${viaRowHtml}
      <div class="sn-dir-field">
        <span class="sn-dir-label">To</span>
        <span class="sn-dir-value">${escHtml(destLabel)}</span>
      </div>
    `;
  }

  function renderDirectionsOptionsBarHtml() {
    const r = state && state.previewRoute;
    const tgt = state && state.previewTarget;
    const prefs = (state && state.prefs) || {};
    const viaStop = (r && r.viaStop) || (tgt && tgt.viaStop) || null;
    const riderLabel = prefs.riderMode === 'BOARD' ? 'Boarder' : 'Skier';
    const preferLabel = (PRIORITY_OPTIONS.find((p) => p.name === prefs.priority) || PRIORITY_OPTIONS[0]).label;
    return `
      <button type="button" class="sn-seg-btn ${previewOptionsOpen ? 'is-active' : ''}" data-act="toggle-preview-options">
        ${I.sliders(15)}
        <span>Options</span>
        <span class="sn-chev-rot ${previewOptionsOpen ? 'is-open' : ''}">${I.chevronDown(15)}</span>
      </button>
      ${!viaStop ? `<button type="button" class="sn-seg-btn" data-act="open-via-picker">+ Add stop</button>` : ''}
      <span class="sn-card-sub" style="margin-left:auto">${escHtml(riderLabel)} · ${escHtml(DIFF_DISPLAY[prefs.maxDifficulty] || '2× Black')} · ${escHtml(preferLabel)}</span>
    `;
  }

  function renderDirectionsSheetContentHtml() {
    const r = state && state.previewRoute;
    const tgt = state && state.previewTarget;
    const viaStop = (r && r.viaStop) || (tgt && tgt.viaStop) || null;
    const destLabel = (r && r.destinationLabel) || (tgt && tgt.destLabel) || '';
    const cw = (r && r.closingWarning) || { level: 'NONE', message: '' };
    const showWarn = Boolean(r && (cw.level === 'TIGHT' || cw.level === 'MISSED'));
    const isDebug = Boolean(state && state.isDebug);
    const alts = Array.isArray(state && state.previewAlternates) ? state.previewAlternates : [];
    const selIdx = Math.max(0, Math.min(Number((state && state.selectedAltIdx) || 0), Math.max(0, alts.length - 1)));

    const ts = r && r.terrainStats;
    const statsStripHtml = ts ? (() => {
      const flatClass = Number(ts.flatPct || 0) > 15 ? 'sn-flat-warn' : '';
      const steepPart = Number(ts.steepestDeg || 0) > 0
        ? ` · max ${Number(ts.steepestDeg).toFixed(0)}°${ts.steepestName ? ' ' + escHtml(ts.steepestName) : ''}`
        : '';
      const flatPart = Number(ts.flatM || 0) >= 20
        ? ` · <span class="${flatClass}">flat ${escHtml(formatDist(ts.flatM))}</span>`
        : '';
      return `<div class="sn-terrain-stats">↓${escHtml(formatVertFt(ts.verticalDropM || 0))} · avg ${Number(ts.avgGradeDeg || 0).toFixed(0)}°${steepPart}${flatPart}</div>`;
    })() : '';

    const showAltList = Boolean(r && !viaStop && alts.length > 0);
    const visibleAlts = showAltList
      ? (previewDetent === 'expanded' ? alts : [alts[selIdx]])
      : [];

    const altRowsHtml = visibleAlts.length > 0 ? `
      <div class="sn-alt-list" role="radiogroup" aria-label="Route options">
        ${visibleAlts.map((alt) => {
          const isSel = alt.idx === selIdx;
          const badgeHtml = (alt.badges || []).map((b) => `<span class="sn-badge ${b === 'Fastest' ? 'is-open' : b === 'Easiest' ? 'is-groomed' : ''}">${escHtml(b)}</span>`).join('');
          const deltaMin = Math.round((Number(alt.deltaSec || 0)) / 60);
          const deltaChip = !isSel && deltaMin !== 0 ? `<span class="sn-badge">${deltaMin > 0 ? '+' : ''}${deltaMin} min</span>` : '';
          return `
            <button type="button" class="sn-alt-row ${isSel ? 'is-selected' : ''}" data-act="select-alt" data-idx="${alt.idx}" role="radio" aria-checked="${isSel}">
              <div class="sn-alt-row-top">
                <span class="sn-alt-eta">${escHtml(formatEtaMin(alt.totalDurationSec))}</span>
                <span class="sn-alt-meta">${alt.liftCount} ${alt.liftCount === 1 ? 'lift' : 'lifts'}${alt.maxDifficulty ? ` · ${I.diffIcon(alt.maxDifficulty, 11)} ${escHtml(DIFF_DISPLAY[alt.maxDifficulty] || alt.maxDifficulty)}` : ''}${alt.via ? ` · via ${escHtml(alt.via)}` : ''}</span>
              </div>
              <div class="sn-alt-badges">${badgeHtml}${deltaChip}</div>
            </button>
          `;
        }).join('')}
        ${previewDetent !== 'expanded' && alts.length > 1 ? `<button type="button" class="sn-alt-more" data-act="toggle-preview-steps">${alts.length - 1} more ${alts.length - 1 === 1 ? 'route' : 'routes'}</button>` : ''}
      </div>
    ` : '';

    const routeBuilt = r && previewDetent === 'expanded' && Array.isArray(r.profileLegs) && r.profileLegs.length > 0
      ? buildRouteProfile(r.profileLegs, profileChartMode)
      : { html: '', model: null };
    if (routeBuilt.model) activeProfileModels.route = routeBuilt.model;
    else delete activeProfileModels.route;
    const routeProfileHtml = routeBuilt.html;

    if (!r) {
      return `
        <div class="sn-unroutable-box">
          <div class="sn-notice is-danger" style="margin-top:0">${I.warning(17)}<span>${escHtml((state && state.previewError) || `No open route to ${destLabel} with current filters or closures.`)}</span></div>
          <div class="sn-sheet-actions">
            <button type="button" class="sn-btn is-primary is-lg" data-act="open-start-picker">Change start</button>
            ${state && state.customStartNodeId ? `<button type="button" class="sn-btn is-lg" data-act="reset-auto-start">Reset to Auto</button>` : ''}
            <button type="button" class="sn-btn is-lg" data-act="toggle-preview-options">Route options</button>
          </div>
        </div>
      `;
    }

    return `
      ${altRowsHtml || `
        <div class="sn-preview-headline">
          <span class="sn-eta-big">${escHtml(formatEtaMin(r.totalDurationSec))}</span>
          <span class="sn-preview-meta">
            <span>${escHtml(formatDist(r.totalDistanceM))}</span>
            <span>·</span>
            <span>${r.liftCount} ${r.liftCount === 1 ? 'lift' : 'lifts'}</span>
            ${r.maxDifficulty ? `<span>·</span>${I.diffIcon(r.maxDifficulty, 13)}<span>${escHtml(DIFF_DISPLAY[r.maxDifficulty] || r.maxDifficulty)}</span>` : ''}
          </span>
        </div>
        ${viaStop ? `<div class="sn-row-badges" style="margin-top:4px"><span class="sn-badge is-groomed">Via ${escHtml(viaStop.label)}</span></div>` : ''}
      `}
      ${statsStripHtml}
      ${r.arrivalLocal && r.closeTimeLocal ? `<div class="sn-sheet-sub">Arrive ${escHtml(r.arrivalLocal)} · lifts close ${escHtml(r.closeTimeLocal)}</div>` : ''}
      ${showWarn ? `<div class="sn-notice ${cw.level === 'MISSED' ? 'is-danger' : ''}">${I.warning(17)}<span>${escHtml(cw.message)}</span></div>` : ''}
      <div class="sn-sheet-actions">
        <button type="button" class="sn-btn is-primary is-lg" data-act="start-nav">${I.directions(19)}<span>Start</span></button>
        ${isDebug ? `<button type="button" class="sn-btn is-lg" data-act="start-sim">Sim</button>` : ''}
        <button type="button" class="sn-btn is-lg" data-act="toggle-preview-steps">${previewDetent === 'expanded' ? 'Hide Details' : 'Details'}</button>
      </div>
      ${routeProfileHtml}
      ${previewDetent === 'expanded' ? renderStepsListHtml(r.steps) : ''}
    `;
  }

  function renderDirections() {
    const r = state && state.previewRoute;
    const tgt = state && state.previewTarget;
    if (!r && !tgt) return '';
    const prefs = (state && state.prefs) || {};

    return `
      <div class="sn-top-stack">
        <div class="sn-dir-card">
          <div class="sn-dir-row">
            <button type="button" class="sn-icon-btn" data-act="dismiss-preview" aria-label="Back to explore">${I.back(22)}</button>
            <div class="sn-dir-fields">
              ${renderDirectionsFieldsHtml()}
            </div>
          </div>
          <div class="sn-dir-options-bar">
            ${renderDirectionsOptionsBarHtml()}
          </div>
          ${previewOptionsOpen ? `<div class="sn-options-panel">${renderDirectionsOptionsPanelInnerHtml(prefs)}</div>` : ''}
        </div>
      </div>

      <section class="sn-sheet ${previewDetent === 'expanded' && r ? 'is-expanded' : ''}" data-sheet="directions" aria-label="Route preview">
        <div class="sn-sheet-handle" data-handle="directions" role="button" tabindex="0" aria-label="Expand or collapse route steps"></div>
        <div class="sn-sheet-content">
          ${renderDirectionsSheetContentHtml()}
        </div>
      </section>
    `;
  }

  function renderArrivalSheetContentHtml(arr) {
    const st = (state && state.status) || {};
    const prefs = (state && state.prefs) || {};
    const suggestions = computeArrivalSuggestions(catalog.items, arr, st, prefs, catalog.primaryLodgePoiId || 'poi:day-lodge');
    return `
      <div class="sn-sheet-header">
        <div style="min-width:0;flex:1">
          <div class="sn-row-badges" style="margin-bottom:4px"><span class="sn-badge is-open">Arrived</span></div>
          <h2 class="sn-sheet-title">${escHtml(arr.destinationLabel)}</h2>
          <p class="sn-sheet-sub">${suggestions.length ? 'Next run from here' : 'Ready for your next route'}</p>
        </div>
        <button type="button" class="sn-icon-btn" data-act="dismiss-arrival" aria-label="Dismiss arrival card">${I.close(20)}</button>
      </div>
      ${suggestions.length ? `
        <div class="sn-arrival-list">
          ${suggestions.map((sg) => {
            if (sg.kind === 'poi') {
              return `<button type="button" class="sn-arrival-row" data-act="arrival-pick" data-dest-id="${escHtml(sg.destNodeId)}" data-dest-label="Day Lodge">${I.lodge(18)}<span class="sn-row-main"><span class="sn-row-title">${escHtml(sg.name)}</span></span></button>`;
            }
            return `<button type="button" class="sn-arrival-row" data-act="arrival-pick" data-dest-id="${escHtml(sg.destNodeId)}" data-dest-label="${escHtml('Bottom of ' + sg.name)}" data-via-node="${escHtml(sg.viaStop.nodeId)}" data-via-label="${escHtml(sg.name)}" data-via-trail="${escHtml(sg.viaStop.trailId)}">${I.diffIcon(sg.difficulty, 15)}<span class="sn-row-main"><span class="sn-row-title">${escHtml(sg.name)}</span></span>${sg.isGroomed ? `<span class="sn-badge is-groomed">Groomed</span>` : ''}</button>`;
          }).join('')}
        </div>
      ` : ''}
      <div class="sn-sheet-actions">
        <button type="button" class="sn-btn is-primary is-lg" data-act="dismiss-arrival">Done</button>
      </div>
    `;
  }

  function renderArrivalCard() {
    const arr = state && state.arrivalInfo;
    if (!arr) return '';
    return `
      ${renderRightRail()}
      <section class="sn-sheet sn-arrival-sheet" data-sheet="arrival" aria-label="Arrived">
        <div class="sn-sheet-handle" data-handle="arrival" aria-hidden="true"></div>
        <div class="sn-sheet-content">
          ${renderArrivalSheetContentHtml(arr)}
        </div>
      </section>
    `;
  }

  function computeNavProgressInfo(nav) {
    const route = nav && nav.route;
    if (!route || !Array.isArray(route.profileLegs) || route.profileLegs.length === 0) return null;
    const theme = (state && state.theme) || 'dark';
    const cacheKey = `${route.routeId || 'r'}|${theme}`;
    let builtStrip = navStripCache.get(cacheKey);
    if (!builtStrip) {
      builtStrip = buildNavProgressStrip(route.profileLegs);
      if (navStripCache.size >= 8) {
        const oldest = navStripCache.keys().next().value;
        navStripCache.delete(oldest);
      }
      navStripCache.set(cacheKey, builtStrip);
    }
    if (!builtStrip || !builtStrip.model) return null;
    const alongM = Number.isFinite(Number(nav.alongRouteM))
      ? Number(nav.alongRouteM)
      : Math.max(0, Number(route.totalDistanceM || 0) - Number(nav.remainingDistanceM || 0));
    const pct = routeAlongToXPct(builtStrip.model, alongM);
    return { cacheKey, svgHtml: builtStrip.svgHtml, pct };
  }

  function renderNavProgressStripHtml(info) {
    if (!info) return '';
    return `
      <div class="sn-nav-progress-strip" data-route-key="${escHtml(info.cacheKey)}" aria-hidden="true">
        ${info.svgHtml}
        <div class="sn-nav-progress-dim" style="width:${info.pct.toFixed(1)}%"></div>
        <div class="sn-nav-progress-cursor" style="left:${info.pct.toFixed(1)}%"></div>
      </div>
    `;
  }

  function getNavDrawerContentSig(nav) {
    const route = nav && nav.route;
    const steps = (route && route.steps) || [];
    const theme = (state && state.theme) || 'dark';
    return `${(route && route.routeId) || ''}|${profileChartMode}|${steps.length}|${theme}`;
  }

  function renderNavStepsDrawerBodyHtml(nav) {
    const route = nav && nav.route;
    const routeSteps = (route && route.steps) || [];
    let navProfileHtml = '';
    if (route && Array.isArray(route.profileLegs) && route.profileLegs.length > 0) {
      const fullBuilt = buildRouteProfile(route.profileLegs, profileChartMode);
      if (fullBuilt.model) activeProfileModels.route = fullBuilt.model;
      else delete activeProfileModels.route;
      navProfileHtml = fullBuilt.html;
    } else {
      delete activeProfileModels.route;
    }
    return `${navProfileHtml}${renderStepsListHtml(routeSteps)}`;
  }

  function renderNavStepsDrawerHtml(nav) {
    const voiceOn = Boolean(state && state.voiceEnabled);
    const sig = getNavDrawerContentSig(nav);
    return `
      <div class="sn-nav-steps-drawer" data-content-sig="${escHtml(sig)}">
        <div class="sn-nav-drawer-tools">
          <button type="button" class="sn-btn" data-act="force-reroute">${I.refresh(16)}<span>Reroute</span></button>
          <button type="button" class="sn-btn ${voiceOn ? 'is-primary' : ''}" data-act="toggle-voice">${voiceOn ? I.voiceOn(16) : I.voiceOff(16)}<span>${voiceOn ? 'Voice on' : 'Muted'}</span></button>
        </div>
        <div class="sn-nav-drawer-body">${renderNavStepsDrawerBodyHtml(nav)}</div>
      </div>
    `;
  }

  function renderRecenterPillHtml() {
    return `<button type="button" class="sn-recenter-pill" data-act="recenter">${I.locate(18)}<span>Recenter</span></button>`;
  }

  function renderActiveNav() {
    const nav = state && state.activeNav;
    if (!nav) return '';
    const cur = nav.currentStep || { action: 'CONTINUE', title: 'Continue on route', subtitle: '' };
    const nxt = nav.nextStep || null;
    const isOff = nav.motionState === 'OFF_ROUTE_PENDING';
    const isLift = Boolean(nav.activeLiftId) || nav.motionState === 'RIDING_LIFT';
    const route = nav.route || null;
    const progressInfo = computeNavProgressInfo(nav);

    return `
      <div class="sn-top-stack">
        <div class="sn-maneuver-card">
          <div class="sn-maneuver-main">
            <div class="sn-maneuver-arrow" data-action="${escHtml(cur.action)}">${I.navArrow(cur.action, 36)}</div>
            <div class="sn-maneuver-text">
              <div class="sn-maneuver-dist">${escHtml(formatDist(nav.distanceToNextStepM))}</div>
              <div class="sn-maneuver-title">${escHtml(cur.title)}</div>
            </div>
          </div>
          <div class="sn-maneuver-then">
            <span class="sn-maneuver-then-text" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${nxt ? `Then: ${escHtml(nxt.title)}` : 'Heading to destination'}</span>
            ${isOff ? `<span class="sn-nav-pill-state is-off">Off route</span>` : isLift && nav.liftEtaSec != null ? `<span class="sn-nav-pill-state">Lift ${escHtml(formatEtaMin(nav.liftEtaSec))}</span>` : ''}
          </div>
        </div>
      </div>

      ${followPaused ? renderRecenterPillHtml() : ''}

      <section class="sn-nav-bottom" aria-label="Active navigation summary">
        <div class="sn-nav-bottom-main">
          <div class="sn-nav-summary">
            <div class="sn-nav-metrics">
              <div class="sn-nav-eta">${escHtml(formatEtaMin(nav.remainingDurationSec))} <span style="color:var(--text-secondary);font-size:15px">· ${escHtml(formatDist(nav.remainingDistanceM))}</span></div>
              <div class="sn-nav-eta-sub">${nav.arrivalLocal && nav.closeTimeLocal ? `Arrive ${escHtml(nav.arrivalLocal)} · lifts close ${escHtml(nav.closeTimeLocal)}` : escHtml((route && route.destinationLabel) || '')}</div>
            </div>
            <button type="button" class="sn-nav-end-btn" data-act="stop-nav" aria-label="End navigation">${I.close(22)}</button>
          </div>
          ${renderNavProgressStripHtml(progressInfo)}
          <div class="sn-nav-controls">
            <button type="button" class="sn-btn" data-act="mark-seg-closed">${I.warning(16)}<span>Mark closed</span></button>
            <button type="button" class="sn-btn ${navStepsOpen ? 'is-primary' : ''}" data-act="toggle-nav-steps"><span class="sn-chev-rot ${navStepsOpen ? 'is-open' : ''}">${I.chevronUp(16)}</span><span>Steps</span></button>
          </div>
        </div>
        ${navStepsOpen ? renderNavStepsDrawerHtml(nav) : ''}
      </section>
    `;
  }

  function renderSearchResultRows(results, emptyMsg) {
    if (!results.length) {
      return `<div class="sn-empty-state">${escHtml(emptyMsg)}</div>`;
    }
    return results.map((item) => {
      const badges = [];
      if (item.difficulty) {
        badges.push(`<span class="sn-badge">${I.diffIcon(item.difficulty, 11)}<span>${escHtml(DIFF_DISPLAY[item.difficulty] || item.difficulty)}</span></span>`);
      }
      if (item.kind === 'lift' || item.kind === 'trail') {
        badges.push(`<span class="sn-badge ${item.isOpen ? 'is-open' : 'is-closed'}">${item.isOpen ? 'Open' : 'Closed'}</span>`);
      }
      if (item.isGroomed) {
        badges.push(`<span class="sn-badge is-groomed">Groomed</span>`);
      }
      if (item.exceedsDifficultyFilter) {
        badges.push(`<span class="sn-badge is-warn">Above filter</span>`);
      }
      if (item.isRecent) {
        badges.push(`<span class="sn-badge">Recent</span>`);
      }
      return `
        <button type="button" class="sn-list-row" data-act="pick-item" data-kind="${escHtml(item.kind)}" data-id="${escHtml(item.id)}">
          ${itemIconHtml(item)}
          <span class="sn-row-main">
            <span class="sn-row-title-line">
              <span class="sn-row-title">${escHtml(item.name)}</span>
              ${badges.join('')}
            </span>
            <span class="sn-row-sub">${escHtml(item.routeTargetLabel || '')}</span>
          </span>
        </button>
      `;
    }).join('');
  }

  function buildSearchResultsHtml() {
    const st = (state && state.status) || {};
    const prefs = (state && state.prefs) || {};
    const recents = (state && state.recents) || [];
    const results = S.searchCatalog(catalog.items, searchQuery, {
      category: searchCategory,
      maxDifficulty: prefs.maxDifficulty || 'double_black',
      closedLiftKeys: st.closedLiftKeys || [],
      closedTrailKeys: st.closedTrailKeys || [],
      groomedTrailKeys: st.groomedTrailKeys || [],
      recents,
    }).filter((x) => !searchGroomedOnly || x.isGroomed);

    if (!searchQuery.trim() && searchCategory === 'all') {
      const quickIds = [
        { kind: 'poi', id: 'poi:day-lodge', label: 'Day Lodge', icon: I.lodge(18) },
        { kind: 'poi', id: 'poi:mokelumne-summit', label: 'Mt. Reba Summit', icon: I.flag(18) },
        { kind: 'lift', id: 'polar-express', label: 'Polar Express', icon: I.lift(18) },
        { kind: 'park', id: 'park:cub-park', label: 'Cub Park', icon: I.park(18) },
        { kind: 'park', id: 'park:kodiak-park', label: 'Kodiak Park', icon: I.park(18) },
        { kind: 'park', id: 'park:rodeo-park', label: 'Rodeo Park', icon: I.park(18) },
      ];
      const recentItems = results.filter((x) => x.isRecent);
      const restItems = results.filter((x) => !x.isRecent);
      return `
        ${recentItems.length ? `<div class="sn-section-label">Recents</div>${renderSearchResultRows(recentItems, '')}` : ''}
        <div class="sn-section-label">Quick Picks</div>
        <div class="sn-quick-grid">
          ${quickIds.map((q) => `<button type="button" class="sn-quick-card" data-act="pick-item" data-kind="${q.kind}" data-id="${q.id}">${q.icon}<span>${escHtml(q.label)}</span></button>`).join('')}
        </div>
        <div class="sn-section-label">All lifts, runs & places</div>
        ${renderSearchResultRows(restItems, 'No items loaded')}
      `;
    }

    return renderSearchResultRows(results, `No matches for "${searchQuery.trim()}"`);
  }

  function renderSearchOverlay() {
    const tabs = [
      { id: 'all', label: 'All' },
      { id: 'lifts', label: 'Lifts' },
      { id: 'trails', label: 'Trails' },
      { id: 'parks', label: 'Parks' },
      { id: 'places', label: 'Places' },
    ];
    const st = (state && state.status) || {};
    const hasGroomed = Array.isArray(st.groomedTrailKeys) && st.groomedTrailKeys.length > 0;
    const isPickVia = searchMode === 'pickVia';
    return `
      <div class="sn-overlay" data-overlay="search" role="dialog" aria-label="${isPickVia ? 'Add stop' : 'Search resort'}">
        <div class="sn-overlay-header">
          <button type="button" class="sn-icon-btn" data-act="close-overlay" aria-label="Back">${I.back(22)}</button>
          <div class="sn-search-input-wrap">
            <input id="sn-search-input" class="sn-search-input" type="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="${isPickVia ? 'Add stop (run, lift, park)…' : `Search ${escHtml(catalog.shortName || 'Bear Valley')}…`}" value="${escHtml(searchQuery)}">
            <button type="button" id="sn-search-clear" class="sn-icon-btn ${searchQuery ? '' : 'sn-hidden'}" data-act="clear-search" aria-label="Clear search">${I.clear(18)}</button>
          </div>
        </div>
        <div class="sn-tabs" role="tablist">
          ${tabs.map((t) => `<button type="button" role="tab" class="sn-tab ${searchCategory === t.id ? 'is-active' : ''}" data-act="search-tab" data-cat="${t.id}">${t.label}</button>`).join('')}
        </div>
        ${hasGroomed && searchCategory === 'trails' ? `
          <div class="sn-search-filter-bar">
            <button type="button" class="sn-seg-btn ${searchGroomedOnly ? 'is-active' : ''}" data-act="toggle-search-groomed">Groomed only</button>
          </div>
        ` : ''}
        <div id="sn-search-results" class="sn-scroll-body">${buildSearchResultsHtml()}</div>
      </div>
    `;
  }

  function renderStartPickerOverlay() {
    const curStart = (state && state.customStartNodeId) || null;
    const opts = catalog.startOptions || [{ nodeId: null, label: 'Auto (GPS / Day Lodge)' }];
    return `
      <div class="sn-overlay" data-overlay="startPicker" role="dialog" aria-label="Choose starting point">
        <div class="sn-overlay-header">
          <button type="button" class="sn-icon-btn" data-act="close-overlay" aria-label="Back">${I.back(22)}</button>
          <h2 class="sn-overlay-title">Choose start</h2>
        </div>
        <div class="sn-scroll-body">
          ${opts.map((o) => {
            const active = (o.nodeId || null) === curStart;
            return `
              <button type="button" class="sn-list-row" data-act="pick-start" data-node-id="${o.nodeId == null ? '' : escHtml(o.nodeId)}">
                <span class="sn-row-icon">${active ? I.check(18) : I.locate(18)}</span>
                <span class="sn-row-main">
                  <span class="sn-row-title">${escHtml(o.label)}</span>
                </span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  function renderLayersBodyHtml() {
    const st = (state && state.status) || {};
    const prefs = (state && state.prefs) || {};
    const mode = (state && state.mapThemeMode) || 'AUTO';
    if (!workerUrlDirty) workerUrlDraft = st.workerUrl || '';

    if (layersTab === 'map') {
      return `
        <div class="sn-layers-pad">
          <div class="sn-card">
            <div class="sn-card-title">Routing & difficulty</div>
            ${renderRoutingPrefsGroupsHtml(prefs, { includeVillageSide: false })}
          </div>
          <div class="sn-card">
            <div class="sn-opt-label">Trail color</div>
            <div class="sn-seg-row">
              <button type="button" class="sn-seg-btn ${trailColorMode === 'difficulty' ? 'is-active' : ''}" data-act="set-trail-color" data-mode="difficulty">Difficulty</button>
              <button type="button" class="sn-seg-btn ${trailColorMode === 'steepness' ? 'is-active' : ''}" data-act="set-trail-color" data-mode="steepness">Steepness</button>
              <button type="button" class="sn-seg-btn ${trailColorMode === 'groomed' && st.freshness === 'FRESH' ? 'is-active' : ''}" data-act="set-trail-color" data-mode="groomed" ${st.freshness !== 'FRESH' ? 'disabled' : ''}>Groomed</button>
            </div>
            ${st.freshness !== 'FRESH' ? `<div class="sn-card-sub">Sync live status to view groomed runs</div>` : ''}
          </div>
          <div class="sn-card">
            <div class="sn-opt-label">Map theme</div>
            <div class="sn-seg-row">
              ${['AUTO', 'DAY', 'DUSK'].map((m) => `<button type="button" class="sn-seg-btn ${mode === m ? 'is-active' : ''}" data-act="set-theme" data-mode="${m}">${m === 'AUTO' ? 'Auto' : m === 'DAY' ? 'Day' : 'Dusk'}</button>`).join('')}
            </div>
          </div>
          <div class="sn-card">
            <div class="sn-card-row">
              <div>
                <div class="sn-card-title">3D Terrain</div>
                <div class="sn-card-sub">Tilted DEM elevation view</div>
              </div>
              <button type="button" class="sn-toggle-pill ${state && state.is3dView ? 'is-on' : ''}" data-act="toggle-3d">${state && state.is3dView ? 'On' : 'Off'}</button>
            </div>
            <div class="sn-card-row">
              <div>
                <div class="sn-card-title">Village Side</div>
                <div class="sn-card-sub">Include lower village-side return runs</div>
              </div>
              <button type="button" class="sn-toggle-pill ${prefs.allowVillageSide ? 'is-on' : ''}" data-act="pref-toggle" data-key="allowVillageSide">${prefs.allowVillageSide ? 'On' : 'Off'}</button>
            </div>
            <div class="sn-card-row">
              <div>
                <div class="sn-card-title">Voice cues</div>
                <div class="sn-card-sub">Spoken turn and lift announcements</div>
              </div>
              <button type="button" class="sn-toggle-pill ${state && state.voiceEnabled ? 'is-on' : ''}" data-act="toggle-voice">${state && state.voiceEnabled ? 'On' : 'Off'}</button>
            </div>
          </div>
          <div class="sn-card">
            <div class="sn-opt-label">Lift queues</div>
            <div class="sn-seg-row">
              ${CROWD_OPTIONS.map((c) => `<button type="button" class="sn-seg-btn ${prefs.crowdLevel === c.name ? 'is-active' : ''}" data-act="pref-crowd" data-val="${c.name}">${c.label}</button>`).join('')}
            </div>
          </div>
          <div class="sn-card">
            <div class="sn-card-title">Status Sync</div>
            <div class="sn-card-sub">${escHtml(st.statusMessage || st.freshness || 'Offline')} · ${escHtml(formatRelativeTime(st.observedAtEpochMs))}</div>
            <input id="sn-worker-url" class="sn-text-input" type="url" placeholder="https://status-worker.example" value="${escHtml(workerUrlDraft)}">
            <div style="display:flex;gap:8px">
              <button type="button" class="sn-btn" data-act="save-worker-url">Save URL</button>
              <button type="button" class="sn-btn is-primary" data-act="refresh-status">${I.refresh(16)}<span>Sync now</span></button>
            </div>
            ${state && !state.hasLocationPermission ? `<button type="button" class="sn-btn" data-act="req-loc">Enable Location Permission</button>` : ''}
          </div>
        </div>
      `;
    }

    if (layersTab === 'closures') {
      const closedLifts = new Set(st.closedLiftKeys || []);
      const closedTrails = new Set(st.closedTrailKeys || []);
      const manualCount = (st.manualLiftKeys || []).length + (st.manualTrailKeys || []).length;
      const lifts = catalog.items.filter((i) => i.kind === 'lift').sort((a, b) => a.name.localeCompare(b.name));
      const trails = catalog.items.filter((i) => i.kind === 'trail').sort((a, b) => a.name.localeCompare(b.name));
      return `
        <div class="sn-layers-pad" style="padding-bottom:6px">
          <div class="sn-card-row">
            <div class="sn-card-sub">${manualCount} manual override${manualCount === 1 ? '' : 's'} active</div>
            <button type="button" class="sn-btn" data-act="clear-manual" ${manualCount === 0 ? 'disabled' : ''}>Clear Manual</button>
          </div>
        </div>
        <div class="sn-section-label">Lifts</div>
        ${lifts.map((l) => {
          const k = l.statusKey || l.id;
          const open = !closedLifts.has(k);
          const opSt = (st.liftStatuses && st.liftStatuses[k]) || (open ? 'open' : 'closed');
          const reason = st.liftReasons && st.liftReasons[k];
          return `
            <div class="sn-list-row" style="min-height:52px">
              <span class="sn-row-main">
                <span class="sn-row-title">${escHtml(l.name)}</span>
                ${reason ? `<span class="sn-row-sub">${escHtml(reason)}</span>` : ''}
              </span>
              <button type="button" class="sn-toggle-pill ${open ? 'is-open' : 'is-closed'}" data-act="toggle-lift" data-key="${escHtml(k)}">${escHtml(statusLabelUi(opSt, open))}</button>
            </div>
          `;
        }).join('')}
        <div class="sn-section-label">Trails</div>
        ${trails.map((t) => {
          const k = t.statusKey || t.id;
          const open = !closedTrails.has(k);
          const opSt = (st.trailStatuses && st.trailStatuses[k]) || (open ? 'open' : 'closed');
          const reason = st.trailReasons && st.trailReasons[k];
          return `
            <div class="sn-list-row" style="min-height:52px">
              <span class="sn-row-main">
                <span class="sn-row-title-line">${I.diffIcon(t.difficulty, 12)}<span class="sn-row-title">${escHtml(t.name)}</span></span>
                ${reason ? `<span class="sn-row-sub">${escHtml(reason)}</span>` : ''}
              </span>
              <button type="button" class="sn-toggle-pill ${open ? 'is-open' : 'is-closed'}" data-act="toggle-trail" data-key="${escHtml(k)}">${escHtml(statusLabelUi(opSt, open))}</button>
            </div>
          `;
        }).join('')}
      `;
    }

    if (layersTab === 'history') {
      const runs = (state && state.runs) || [];
      if (!runs.length) return `<div class="sn-empty-state">No navigated runs yet.</div>`;
      return runs.map((run) => `
        <div class="sn-list-row">
          <span class="sn-row-icon">${I.history(18)}</span>
          <span class="sn-row-main">
            <span class="sn-row-title">${escHtml(run.destinationLabel || 'Run')}</span>
            <span class="sn-row-sub">${escHtml(run.startLabel || '')}${run.viaSummary ? ' · ' + escHtml(run.viaSummary) : ''} · ${escHtml(formatRelativeTime(run.endedAtMs || run.startedAtMs))}</span>
          </span>
        </div>
      `).join('');
    }

    // flag tab
    const flags = (state && state.issueFlags) || [];
    return `
      <div class="sn-layers-pad">
        <div class="sn-card">
          <div class="sn-card-title">Report map issue</div>
          <div class="sn-seg-row">
            ${ISSUE_TAGS.map((t) => `<button type="button" class="sn-seg-btn ${flagTag === t.wire ? 'is-active' : ''}" data-act="flag-tag" data-tag="${t.wire}">${escHtml(t.label)}</button>`).join('')}
          </div>
          <textarea id="sn-flag-note" class="sn-textarea" placeholder="Add a short note (junction, signage, closure…)">${escHtml(flagNote)}</textarea>
          <div style="display:flex;gap:8px">
            <button type="button" class="sn-btn is-primary" style="flex:1" data-act="save-flag">${I.flag(16)}<span>Save Flag</span></button>
            <button type="button" class="sn-btn" data-act="export-flags">Export GeoJSON</button>
          </div>
        </div>
        <div class="sn-section-label" style="padding:4px 2px 0">Saved flags (${flags.length})</div>
        ${flags.length ? flags.map((fl) => `
          <div class="sn-card" style="gap:4px">
            <div class="sn-row-title-line">
              <span class="sn-badge is-warn">${escHtml(fl.tagLabel || fl.tag)}</span>
              <span class="sn-card-sub">${escHtml(fl.nearestName || '')}</span>
            </div>
            ${fl.note ? `<div class="sn-card-title" style="font-weight:400">${escHtml(fl.note)}</div>` : ''}
          </div>
        `).join('') : `<div class="sn-card-sub">No saved flags yet.</div>`}
      </div>
    `;
  }

  function renderLayersOverlay() {
    const tabs = [
      { id: 'map', label: 'Map' },
      { id: 'closures', label: 'Closures' },
      { id: 'history', label: 'History' },
      { id: 'flag', label: 'Flag' },
    ];
    return `
      <div class="sn-overlay" data-overlay="layers" role="dialog" aria-label="Layers and resort tools">
        <div class="sn-overlay-header">
          <button type="button" class="sn-icon-btn" data-act="close-overlay" aria-label="Close layers">${I.back(22)}</button>
          <h2 class="sn-overlay-title">Layers & Tools</h2>
        </div>
        <div class="sn-tabs" role="tablist">
          ${tabs.map((t) => `<button type="button" role="tab" class="sn-tab ${layersTab === t.id ? 'is-active' : ''}" data-act="layers-tab" data-tab="${t.id}">${t.label}</button>`).join('')}
        </div>
        <div class="sn-scroll-body">${renderLayersBodyHtml()}</div>
      </div>
    `;
  }

  function renderToast() {
    const undo = state && state.undoAction;
    const toast = state && state.toast;
    const mode = currentScreenMode();
    const highCls = mode === 'activeNav' || mode === 'place' || mode === 'directions' || mode === 'arrival' ? 'is-high' : '';
    if (undo && undo.label) {
      return `
        <div class="sn-toast ${highCls}" role="status">
          <span>${escHtml(undo.label)}</span>
          <button type="button" class="sn-toast-cta" data-act="undo-action" data-kind="${escHtml(undo.kind)}">${escHtml(undo.cta || 'Undo')}</button>
        </div>
      `;
    }
    if (toast && toast.message) {
      return `
        <div class="sn-toast ${highCls}" role="status">
          <span>${escHtml(toast.message)}</span>
          <button type="button" class="sn-icon-btn" style="color:#f0f0f2;width:36px;height:36px" data-act="dismiss-toast" aria-label="Dismiss">${I.close(16)}</button>
        </div>
      `;
    }
    return '';
  }

  function getToastSig() {
    const undo = state && state.undoAction;
    const toast = state && state.toast;
    if (undo && undo.label) {
      return `undo|${undo.kind || ''}|${undo.label}|${undo.cta || 'Undo'}`;
    }
    if (toast && toast.message) {
      return `toast|${toast.message}`;
    }
    return '';
  }

  function syncToastLayer() {
    const nextSig = getToastSig();
    const mode = currentScreenMode();
    const isHigh = mode === 'activeNav' || mode === 'place' || mode === 'directions' || mode === 'arrival';
    const liveToast = toastLayer.querySelector('.sn-toast:not([data-closing])');

    if (nextSig === mountedToastSig) {
      if (liveToast) {
        liveToast.classList.toggle('is-high', isHigh);
      }
      return;
    }

    if (liveToast) {
      animateExitAndRemove(liveToast, { maxWaitMs: 180 });
    }
    mountedToastSig = nextSig;
    if (nextSig) {
      const nextEl = htmlToEl(renderToast());
      if (nextEl) toastLayer.appendChild(nextEl);
    }
  }

  function syncNavBottomHeight() {
    const navBottom = stageLayer.querySelector('.sn-nav-bottom:not([data-closing])');
    if (navBottom && navBottom.offsetHeight > 0) {
      uiRoot.style.setProperty('--sn-nav-bottom-h', `${navBottom.offsetHeight}px`);
    } else {
      uiRoot.style.removeProperty('--sn-nav-bottom-h');
    }
  }

  function detachNavBottomResizeObserver() {
    if (navResizeObserver) {
      try { navResizeObserver.disconnect(); } catch (_e) {}
      navResizeObserver = null;
    }
    uiRoot.style.removeProperty('--sn-nav-bottom-h');
  }

  function attachNavBottomResizeObserver(navBottom) {
    detachNavBottomResizeObserver();
    syncNavBottomHeight();
    if (!navBottom || typeof ResizeObserver !== 'function') return;
    navResizeObserver = new ResizeObserver(() => {
      syncNavBottomHeight();
    });
    navResizeObserver.observe(navBottom);
  }

  function cancelActiveSheetDrag() {
    if (typeof activeDragCleanup === 'function') {
      const fn = activeDragCleanup;
      activeDragCleanup = null;
      fn();
    }
  }

  function cancelOverlaySwipe() {
    if (typeof overlaySwipeCleanup === 'function') {
      const fn = overlaySwipeCleanup;
      overlaySwipeCleanup = null;
      fn();
    }
  }

  function clearBackGestureTarget(flushFirst = false) {
    if (!activeBackGesture) return;
    const { el, scrimEl } = activeBackGesture;
    activeBackGesture = null;
    if (el) {
      el.classList.remove('is-swiping-back');
      if (flushFirst) void el.offsetWidth;
      el.style.transform = '';
      el.style.opacity = '';
    }
    if (scrimEl) {
      scrimEl.classList.remove('is-swiping-back');
      if (flushFirst) void scrimEl.offsetWidth;
      scrimEl.style.opacity = '';
    }
  }

  function setSheetDetent(kind, nextDetent) {
    if (kind === 'place') {
      const target = nextDetent === 'half' ? 'half' : 'peek';
      if (placeDetent === target) return;
      placeDetent = target;
      syncCanGoBack();
      const sheetEl = stageLayer.querySelector('[data-sheet="place"]:not([data-closing])');
      if (sheetEl) {
        animateHeightResize(
          sheetEl,
          () => {
            sheetEl.classList.toggle('is-half', placeDetent === 'half');
          },
          { expand: placeDetent === 'half', openDuration: 200, closeDuration: 170 },
        );
      }
      applySettledPadding(true);
      return;
    }
    if (kind === 'directions') {
      const target = nextDetent === 'expanded' ? 'expanded' : 'peek';
      if (previewDetent === target) return;
      previewDetent = target;
      syncCanGoBack();
      const sheetEl = stageLayer.querySelector('[data-sheet="directions"]:not([data-closing])');
      if (sheetEl) {
        const r = state && state.previewRoute;
        animateHeightResize(
          sheetEl,
          () => {
            sheetEl.classList.toggle('is-expanded', previewDetent === 'expanded' && Boolean(r));
            const contentEl = sheetEl.querySelector('.sn-sheet-content');
            if (contentEl) {
              if (previewDetent === 'peek') contentEl.scrollTop = 0;
              const nextHtml = renderDirectionsSheetContentHtml();
              contentEl._lastHtml = nextHtml;
              contentEl.innerHTML = nextHtml;
              wireProfileScrub(contentEl);
            }
          },
          { expand: previewDetent === 'expanded', openDuration: 200, closeDuration: 170 },
        );
      }
      applySettledPadding(true);
    }
  }

  function dismissSheetAnimated(sheetEl, kind) {
    cancelActiveSheetDrag();
    const fKey = kind === 'place' && state && state.inspectedFeature
      ? `${state.inspectedFeature.kind}:${state.inspectedFeature.id}`
      : null;
    lastDismissedSheet = { kind, untilMs: Date.now() + 300, featureKey: fKey };
    if (sheetEl && sheetEl.parentNode && !sheetEl.hasAttribute('data-closing')) {
      const hadInline = Boolean(sheetEl.style.transform || sheetEl.style.opacity);
      sheetEl.classList.remove('is-dragging', 'is-swiping-back');
      if (hadInline) void sheetEl.offsetWidth;
      sheetEl.style.transform = '';
      sheetEl.style.opacity = '';
      animateExitAndRemove(sheetEl, { maxWaitMs: 185 });
    }
    if (kind === 'place') {
      placeDetent = 'peek';
      syncCanGoBack();
      send({ type: 'dismissInspect' });
    } else if (kind === 'directions') {
      previewDetent = 'peek';
      previewOptionsOpen = false;
      syncCanGoBack();
      send({ type: 'dismissPreview' });
    } else if (kind === 'arrival') {
      syncCanGoBack();
      send({ type: 'dismissArrival' });
    }
  }

  function togglePreviewOptionsPanel(nextOpen) {
    const want = Boolean(nextOpen);
    if (previewOptionsOpen === want) return;
    previewOptionsOpen = want;
    syncCanGoBack();
    const dirCard = stageLayer.querySelector('.sn-top-stack:not([data-closing]) .sn-dir-card');
    if (dirCard) {
      const optBtn = dirCard.querySelector('[data-act="toggle-preview-options"]');
      if (optBtn) {
        optBtn.classList.toggle('is-active', want);
        const chev = optBtn.querySelector('.sn-chev-rot');
        if (chev) chev.classList.toggle('is-open', want);
      }
      const optBar = dirCard.querySelector('.sn-dir-options-bar');
      if (optBar) optBar._lastHtml = null;
      let panel = dirCard.querySelector('.sn-options-panel');
      if (want) {
        const prefs = (state && state.prefs) || {};
        const nextPanelHtml = renderDirectionsOptionsPanelInnerHtml(prefs);
        if (!panel) {
          panel = document.createElement('div');
          panel.className = 'sn-options-panel';
        }
        panel._lastHtml = nextPanelHtml;
        panel.innerHTML = nextPanelHtml;
        animateCollapsiblePanel(dirCard, panel, true);
      } else if (panel) {
        animateCollapsiblePanel(dirCard, panel, false);
      }
    }
    applySettledPadding(true);
  }

  function toggleNavStepsDrawer(nextOpen) {
    const want = Boolean(nextOpen);
    if (navStepsOpen === want) return;
    navStepsOpen = want;
    syncCanGoBack();
    const navBottom = stageLayer.querySelector('.sn-nav-bottom:not([data-closing])');
    if (navBottom) {
      const stepsBtn = navBottom.querySelector('[data-act="toggle-nav-steps"]');
      if (stepsBtn) {
        stepsBtn.classList.toggle('is-primary', want);
        const chev = stepsBtn.querySelector('.sn-chev-rot');
        if (chev) chev.classList.toggle('is-open', want);
      }
      let drawer = navBottom.querySelector('.sn-nav-steps-drawer');
      if (want) {
        const nav = state && state.activeNav;
        if (!drawer && nav) {
          drawer = htmlToEl(renderNavStepsDrawerHtml(nav));
          if (drawer) {
            wireProfileScrub(drawer);
            wireStepsDrawerDrag(drawer);
          }
        }
        if (drawer) {
          animateCollapsiblePanel(navBottom, drawer, true, { onDone: syncNavBottomHeight });
        }
      } else if (drawer) {
        animateCollapsiblePanel(navBottom, drawer, false, { onDone: syncNavBottomHeight });
      }
      syncNavBottomHeight();
    }
    applySettledPadding(true);
  }

  function wireSheetDrag(sheetEl, kind) {
    if (!sheetEl || sheetEl._sheetDragWired) return;
    sheetEl._sheetDragWired = true;
    const contentEl = sheetEl.querySelector('.sn-sheet-content');

    let activeSource = null; // null | 'pointer' | 'touch'
    let pointerId = null;
    let touchId = null;
    let zone = null; // 'handle' | 'header' | 'content'
    let locked = false;
    let moved = false;
    let suppressClick = false;
    let startX = 0;
    let startY = 0;
    let prevY = 0;
    let prevT = 0;
    let lastRawDy = 0;
    let velocity = 0;

    const resetDragState = (clearStyles = true) => {
      if (activeSource === 'pointer' && pointerId != null && sheetEl.hasPointerCapture && sheetEl.hasPointerCapture(pointerId)) {
        try { sheetEl.releasePointerCapture(pointerId); } catch (_e) {}
      }
      activeSource = null;
      pointerId = null;
      touchId = null;
      zone = null;
      locked = false;
      moved = false;
      lastRawDy = 0;
      velocity = 0;
      if (clearStyles) {
        sheetEl.classList.remove('is-dragging');
        sheetEl.style.transform = '';
        sheetEl.style.opacity = '';
      }
      if (activeDragCleanup === cleanup) activeDragCleanup = null;
    };

    const cleanup = () => resetDragState(true);

    const resolveZone = (target) => {
      if (!target || typeof target.closest !== 'function') return null;
      if (target.closest('.sn-profile-plot')) return null;
      if (target.closest('.sn-sheet-handle')) return 'handle';
      if (target.closest('.sn-sheet-header')) {
        if (target.closest('button, a, input, select, textarea, label, [data-act]')) return null;
        return 'header';
      }
      if (target.closest('.sn-sheet-content')) {
        if (target.closest('input, select, textarea, label')) return null;
        return 'content';
      }
      return null;
    };

    const applyMove = (clientX, clientY, isTouch) => {
      const dx = clientX - startX;
      const rawDy = clientY - startY;

      if (!locked) {
        if (Math.abs(dx) <= 8 && Math.abs(rawDy) <= 8) return false;
        if (Math.abs(dx) >= Math.abs(rawDy)) {
          resetDragState(true);
          return false;
        }
        if (zone === 'content') {
          if (rawDy <= 0 || (contentEl && contentEl.scrollTop > 0)) {
            resetDragState(true);
            return false;
          }
        }
        locked = true;
        moved = true;
        sheetEl.classList.add('is-dragging');
        if (!isTouch && pointerId != null && sheetEl.setPointerCapture) {
          try { sheetEl.setPointerCapture(pointerId); } catch (_e) {}
        }
      }

      const now = performance.now();
      const dt = Math.max(1, now - prevT);
      velocity = (clientY - prevY) / dt;
      prevY = clientY;
      prevT = now;
      lastRawDy = rawDy;

      const detent = kind === 'place' ? placeDetent : (kind === 'directions' ? previewDetent : 'peek');
      let visualDy;
      if (rawDy < 0 && (kind === 'arrival' || detent === 'half' || detent === 'expanded')) {
        visualDy = Math.max(-44, rawDy * 0.25);
      } else if (rawDy < 0) {
        visualDy = Math.max(-140, rawDy);
      } else {
        visualDy = Math.min(Math.max(240, sheetEl.offsetHeight || 360), rawDy);
      }
      sheetEl.style.transform = `translate3d(0, ${visualDy.toFixed(1)}px, 0)`;

      if (rawDy > 0 && (kind === 'arrival' || detent === 'peek')) {
        const sheetH = Math.max(180, sheetEl.offsetHeight || 240);
        const fade = Math.max(0.65, 1 - (visualDy / sheetH) * 0.35);
        sheetEl.style.opacity = fade.toFixed(3);
      } else {
        sheetEl.style.opacity = '';
      }
      return true;
    };

    const commitFinish = (cancelled) => {
      const wasZone = zone;
      const wasMoved = moved;
      const finalDy = lastRawDy;
      const finalVel = velocity;

      if (cancelled) {
        resetDragState(true);
        return;
      }

      if (wasMoved) suppressClick = true;

      const detent = kind === 'place' ? placeDetent : (kind === 'directions' ? previewDetent : 'peek');
      const decision = computeSheetDragDecision({
        kind,
        detent,
        dy: finalDy,
        velocity: finalVel,
        moved: wasMoved,
        fromHandle: wasZone === 'handle',
      });

      if (decision.action === 'dismiss') {
        resetDragState(false);
        haptic('tick');
        dismissSheetAnimated(sheetEl, kind);
        return;
      }

      resetDragState(true);
      if (decision.action === 'toggleDetent') {
        haptic('tick');
        if (kind === 'place') setSheetDetent('place', placeDetent === 'peek' ? 'half' : 'peek');
        else if (kind === 'directions') setSheetDetent('directions', previewDetent === 'peek' ? 'expanded' : 'peek');
      } else if (decision.action === 'expand') {
        haptic('tick');
        if (kind === 'place') setSheetDetent('place', 'half');
        else if (kind === 'directions') setSheetDetent('directions', 'expanded');
      } else if (decision.action === 'collapseToPeek') {
        haptic('tick');
        setSheetDetent(kind, 'peek');
      }
    };

    const findTouch = (list, id) => {
      for (const t of Array.from(list || [])) {
        if (t.identifier === id) return t;
      }
      return null;
    };

    // Mouse / Pen drag via Pointer Events (touch handled below via Touch Events to avoid Chromium pan pointercancel)
    sheetEl.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'touch') return;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      if (activeSource !== null || sheetEl.hasAttribute('data-closing')) return;
      const z = resolveZone(ev.target);
      if (!z) return;

      activeSource = 'pointer';
      pointerId = ev.pointerId;
      zone = z;
      locked = false;
      moved = false;
      suppressClick = false;
      startX = ev.clientX;
      startY = ev.clientY;
      prevY = ev.clientY;
      prevT = performance.now();
      lastRawDy = 0;
      velocity = 0;
      activeDragCleanup = cleanup;

      if (zone === 'handle' && sheetEl.setPointerCapture) {
        try { sheetEl.setPointerCapture(pointerId); } catch (_e) {}
      }
    });

    sheetEl.addEventListener('pointermove', (ev) => {
      if (activeSource !== 'pointer' || ev.pointerId !== pointerId) return;
      applyMove(ev.clientX, ev.clientY, false);
    });

    sheetEl.addEventListener('pointerup', (ev) => {
      if (activeSource !== 'pointer' || ev.pointerId !== pointerId) return;
      commitFinish(false);
    });

    sheetEl.addEventListener('pointercancel', (ev) => {
      if (activeSource !== 'pointer' || ev.pointerId !== pointerId) return;
      commitFinish(true);
    });

    // Touch drag via Touch Events ({ passive: false } on touchmove prevents browser scroll hijack once locked)
    sheetEl.addEventListener('touchstart', (ev) => {
      if (sheetEl.hasAttribute('data-closing')) return;
      if ((ev.touches ? ev.touches.length : 0) !== 1) {
        if (activeSource === 'touch') resetDragState(true);
        return;
      }
      if (activeSource !== null) return;
      const z = resolveZone(ev.target);
      if (!z) return;
      const t = ev.touches[0];

      activeSource = 'touch';
      touchId = t.identifier;
      zone = z;
      locked = false;
      moved = false;
      suppressClick = false;
      startX = t.clientX;
      startY = t.clientY;
      prevY = t.clientY;
      prevT = performance.now();
      lastRawDy = 0;
      velocity = 0;
      activeDragCleanup = cleanup;
    }, { passive: true });

    sheetEl.addEventListener('touchmove', (ev) => {
      if (activeSource !== 'touch') return;
      if ((ev.touches ? ev.touches.length : 0) !== 1) {
        resetDragState(true);
        return;
      }
      const t = findTouch(ev.touches, touchId);
      if (!t) return;
      const isLocked = applyMove(t.clientX, t.clientY, true);
      if (isLocked && ev.cancelable) {
        ev.preventDefault();
      }
    }, { passive: false });

    sheetEl.addEventListener('touchend', (ev) => {
      if (activeSource !== 'touch') return;
      const t = findTouch(ev.changedTouches, touchId);
      if (!t) return;
      commitFinish(false);
    }, { passive: true });

    sheetEl.addEventListener('touchcancel', () => {
      if (activeSource !== 'touch') return;
      commitFinish(true);
    }, { passive: true });

    sheetEl.addEventListener('click', (ev) => {
      if (suppressClick) {
        suppressClick = false;
        ev.stopPropagation();
        ev.preventDefault();
      }
    }, true);
  }

  function wireStepsDrawerDrag(drawerEl) {
    if (!drawerEl || drawerEl._stepsDragWired) return;
    drawerEl._stepsDragWired = true;
    let activeSource = null; // null | 'pointer' | 'touch'
    let pointerId = null;
    let touchId = null;
    let locked = false;
    let suppressClick = false;
    let startX = 0;
    let startY = 0;
    let prevY = 0;
    let prevT = 0;
    let lastDy = 0;
    let velocity = 0;

    const reset = () => {
      if (activeSource === 'pointer' && pointerId != null && drawerEl.hasPointerCapture && drawerEl.hasPointerCapture(pointerId)) {
        try { drawerEl.releasePointerCapture(pointerId); } catch (_e) {}
      }
      activeSource = null;
      pointerId = null;
      touchId = null;
      locked = false;
      lastDy = 0;
      velocity = 0;
      drawerEl.classList.remove('is-dragging');
      drawerEl.style.transform = '';
      drawerEl.style.opacity = '';
      if (activeDragCleanup === reset) activeDragCleanup = null;
    };

    const applyMove = (clientX, clientY, isTouch) => {
      const dx = clientX - startX;
      const dy = clientY - startY;
      if (!locked) {
        if (Math.abs(dx) <= 8 && Math.abs(dy) <= 8) return false;
        if (Math.abs(dx) >= Math.abs(dy) || dy <= 0 || drawerEl.scrollTop > 0) {
          reset();
          return false;
        }
        locked = true;
        drawerEl.classList.add('is-dragging');
        if (!isTouch && pointerId != null && drawerEl.setPointerCapture) {
          try { drawerEl.setPointerCapture(pointerId); } catch (_e) {}
        }
      }
      const now = performance.now();
      const dt = Math.max(1, now - prevT);
      velocity = (clientY - prevY) / dt;
      prevY = clientY;
      prevT = now;
      lastDy = Math.max(0, Math.min(180, dy));
      drawerEl.style.transform = `translate3d(0, ${lastDy.toFixed(1)}px, 0)`;
      drawerEl.style.opacity = Math.max(0.65, 1 - lastDy / 240).toFixed(3);
      return true;
    };

    const commitFinish = (cancelled) => {
      const wasLocked = locked;
      const dy = lastDy;
      const vel = velocity;
      reset();
      if (wasLocked) suppressClick = true;
      if (!cancelled && wasLocked && (dy > 60 || vel > 0.45)) {
        haptic('tick');
        toggleNavStepsDrawer(false);
      }
    };

    const findTouch = (list, id) => {
      for (const t of Array.from(list || [])) {
        if (t.identifier === id) return t;
      }
      return null;
    };

    drawerEl.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'touch') return;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      if (activeSource !== null) return;
      const target = ev.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('.sn-profile-plot, input, select, textarea')) return;
      activeSource = 'pointer';
      pointerId = ev.pointerId;
      locked = false;
      suppressClick = false;
      startX = ev.clientX;
      startY = ev.clientY;
      prevY = ev.clientY;
      prevT = performance.now();
      lastDy = 0;
      velocity = 0;
      activeDragCleanup = reset;
    });

    drawerEl.addEventListener('pointermove', (ev) => {
      if (activeSource !== 'pointer' || ev.pointerId !== pointerId) return;
      applyMove(ev.clientX, ev.clientY, false);
    });

    drawerEl.addEventListener('pointerup', (ev) => {
      if (activeSource !== 'pointer' || ev.pointerId !== pointerId) return;
      commitFinish(false);
    });

    drawerEl.addEventListener('pointercancel', (ev) => {
      if (activeSource !== 'pointer' || ev.pointerId !== pointerId) return;
      commitFinish(true);
    });

    drawerEl.addEventListener('touchstart', (ev) => {
      if ((ev.touches ? ev.touches.length : 0) !== 1) {
        if (activeSource === 'touch') reset();
        return;
      }
      if (activeSource !== null) return;
      const target = ev.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('.sn-profile-plot, input, select, textarea')) return;
      const t = ev.touches[0];
      activeSource = 'touch';
      touchId = t.identifier;
      locked = false;
      suppressClick = false;
      startX = t.clientX;
      startY = t.clientY;
      prevY = t.clientY;
      prevT = performance.now();
      lastDy = 0;
      velocity = 0;
      activeDragCleanup = reset;
    }, { passive: true });

    drawerEl.addEventListener('touchmove', (ev) => {
      if (activeSource !== 'touch') return;
      if ((ev.touches ? ev.touches.length : 0) !== 1) {
        reset();
        return;
      }
      const t = findTouch(ev.touches, touchId);
      if (!t) return;
      const isLocked = applyMove(t.clientX, t.clientY, true);
      if (isLocked && ev.cancelable) {
        ev.preventDefault();
      }
    }, { passive: false });

    drawerEl.addEventListener('touchend', (ev) => {
      if (activeSource !== 'touch') return;
      const t = findTouch(ev.changedTouches, touchId);
      if (!t) return;
      commitFinish(false);
    }, { passive: true });

    drawerEl.addEventListener('touchcancel', () => {
      if (activeSource !== 'touch') return;
      commitFinish(true);
    }, { passive: true });

    drawerEl.addEventListener('click', (ev) => {
      if (suppressClick) {
        suppressClick = false;
        ev.stopPropagation();
        ev.preventDefault();
      }
    }, true);
  }

  function wireOverlaySwipeBack(overlayEl, scrimEl) {
    if (!overlayEl || overlayEl._swipeWired) return;
    overlayEl._swipeWired = true;
    let drag = null;
    let docListenersBound = false;

    const clearInline = (flushFirst = false) => {
      overlayEl.classList.remove('is-swiping-back');
      if (scrimEl) scrimEl.classList.remove('is-swiping-back');
      if (flushFirst) {
        void overlayEl.offsetWidth;
        if (scrimEl) void scrimEl.offsetWidth;
      }
      overlayEl.style.transform = '';
      overlayEl.style.opacity = '';
      if (scrimEl) scrimEl.style.opacity = '';
    };

    const flushDeferredOverlayPatch = () => {
      if (!pendingOverlayPatchDuringSwipe) return;
      pendingOverlayPatchDuringSwipe = false;
      if (activeOverlay !== null) syncOverlayLayer(true);
    };

    const detachDocListeners = () => {
      if (!docListenersBound) return;
      docListenersBound = false;
      document.removeEventListener('touchmove', onDocTouchMove);
      document.removeEventListener('touchend', onDocTouchEnd);
      document.removeEventListener('touchcancel', onDocTouchCancel);
    };

    const cancelDrag = () => {
      if (!drag) return;
      drag = null;
      isOverlaySwipingBack = false;
      detachDocListeners();
      clearInline(false);
      if (overlaySwipeCleanup === cancelDrag) overlaySwipeCleanup = null;
      flushDeferredOverlayPatch();
    };

    const shouldYieldTarget = (target) => {
      if (!target || typeof target.closest !== 'function') return false;
      if (target.closest('input, textarea, select')) return true;
      let cur = target;
      while (cur && cur !== overlayEl && cur !== document.body) {
        if (cur.scrollWidth && cur.clientWidth && cur.scrollWidth > cur.clientWidth + 4) {
          const ovx = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(cur).overflowX : '';
          if (ovx === 'auto' || ovx === 'scroll') return true;
        }
        cur = cur.parentElement;
      }
      return false;
    };

    const findTouch = (list, id) => {
      for (const t of Array.from(list || [])) {
        if (t.identifier === id) return t;
      }
      return null;
    };

    const onDocTouchMove = (e) => {
      if (!drag) return;
      if ((e.touches ? e.touches.length : 0) !== 1) {
        cancelDrag();
        return;
      }
      const t = findTouch(e.touches, drag.touchId);
      if (!t) return;
      const dx = t.clientX - drag.startX;
      const dy = t.clientY - drag.startY;
      if (!drag.locked) {
        if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) >= SWIPE_LOCK_THRESHOLD_PX) {
          cancelDrag();
          return;
        }
        if (Math.abs(dx) < SWIPE_LOCK_THRESHOLD_PX) return;
        if (dx <= 0) {
          cancelDrag();
          return;
        }
        drag.locked = true;
        overlayEl.classList.add('is-swiping-back');
        if (scrimEl) scrimEl.classList.add('is-swiping-back');
      }
      const now = Date.now();
      const dt = Math.max(1, now - drag.lastT);
      drag.vx = (t.clientX - drag.lastX) / dt;
      drag.lastX = t.clientX;
      drag.lastT = now;
      drag.dx = Math.max(0, dx);
      const progress = Math.max(0, Math.min(1, drag.dx / drag.width));
      overlayEl.style.transform = `translate3d(${drag.dx.toFixed(1)}px, 0, 0)`;
      overlayEl.style.opacity = (1 - progress * 0.15).toFixed(3);
      if (scrimEl) scrimEl.style.opacity = (1 - progress * 0.85).toFixed(3);
    };

    const finish = (e, cancelled) => {
      if (!drag) return;
      const active = drag;
      if (!cancelled) {
        const t = findTouch(e.changedTouches, active.touchId);
        if (!t) return;
      }
      drag = null;
      isOverlaySwipingBack = false;
      detachDocListeners();
      if (overlaySwipeCleanup === cancelDrag) overlaySwipeCleanup = null;
      if (!active.locked || cancelled) {
        clearInline(false);
        flushDeferredOverlayPatch();
        return;
      }
      const decision = computeSwipeBackDecision({ dx: active.dx, width: active.width, vx: active.vx });
      if (decision.shouldClose) {
        pendingOverlayPatchDuringSwipe = false;
        clearInline(true);
        haptic('tick');
        if (activeOverlay === 'search') searchMode = 'navigate';
        closeOverlay({ edge: 'left' });
      } else {
        clearInline(false);
        flushDeferredOverlayPatch();
      }
    };

    const onDocTouchEnd = (e) => finish(e, false);
    const onDocTouchCancel = (e) => finish(e, true);

    overlayEl.addEventListener('touchstart', (e) => {
      if (overlayEl.hasAttribute('data-closing')) return;
      if ((e.touches ? e.touches.length : 0) !== 1) {
        cancelDrag();
        return;
      }
      const t = e.touches[0];
      const vw = Number(window.innerWidth || 0);
      if (t.clientX < SWIPE_EDGE_GUARD_PX || (vw > 0 && t.clientX > vw - SWIPE_EDGE_GUARD_PX)) {
        return;
      }
      if (shouldYieldTarget(e.target)) return;
      const width = Math.max(240, overlayEl.offsetWidth || vw || 360);
      drag = {
        touchId: t.identifier,
        startX: t.clientX,
        startY: t.clientY,
        lastX: t.clientX,
        lastT: Date.now(),
        vx: 0,
        dx: 0,
        locked: false,
        width,
      };
      isOverlaySwipingBack = true;
      overlaySwipeCleanup = cancelDrag;
      if (!docListenersBound) {
        docListenersBound = true;
        document.addEventListener('touchmove', onDocTouchMove, { passive: true });
        document.addEventListener('touchend', onDocTouchEnd, { passive: true });
        document.addEventListener('touchcancel', onDocTouchCancel, { passive: true });
      }
    }, { passive: true });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelOverlaySwipe();
      cancelActiveSheetDrag();
      clearBackGestureTarget(false);
    }
  });
  window.addEventListener('blur', () => {
    cancelOverlaySwipe();
    cancelActiveSheetDrag();
    clearBackGestureTarget(false);
  });
  window.addEventListener('orientationchange', () => {
    cancelOverlaySwipe();
    cancelActiveSheetDrag();
    clearBackGestureTarget(false);
  });

  function wireProfileScrub(rootEl) {
    if (!rootEl) return;
    const plots = rootEl.querySelectorAll('.sn-profile-plot[data-profile-key]');
    plots.forEach((plot) => {
      const key = plot.getAttribute('data-profile-key');
      const model = activeProfileModels[key];
      const wrap = plot.closest('.sn-profile-wrap');
      const readout = wrap ? wrap.querySelector('[data-profile-readout]') : null;
      const cursor = plot.querySelector('.sn-profile-cursor');
      const dot = plot.querySelector('.sn-profile-dot');
      if (!model || !readout || !cursor || !dot) return;

      let active = false;
      let moved = false;
      let downX = 0;
      let downY = 0;
      let suppressClick = false;

      const updateAt = (clientX) => {
        const rect = plot.getBoundingClientRect();
        if (!rect.width) return;
        const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        const sample = lookupProfileSample(model, frac);
        if (!sample) return;
        cursor.style.display = 'block';
        cursor.style.left = `${sample.xPct.toFixed(2)}%`;
        dot.style.display = 'block';
        dot.style.left = `${sample.xPct.toFixed(2)}%`;
        dot.style.top = `${sample.yPct.toFixed(2)}%`;
        dot.style.background = sample.color;

        if (sample.kind === 'lift') {
          readout.innerHTML = `<span class="sn-profile-swatch" style="background:var(--lift-red)"></span>${escHtml(sample.name)} · ${escHtml(formatEleFt(sample.startEleM))} → ${escHtml(formatEleFt(sample.endEleM))}`;
        } else {
          const degStr = `${sample.deg.toFixed(0)}° (${sample.gradePct}%)`;
          const prefix = sample.name ? `${escHtml(sample.name)} · ` : '';
          readout.innerHTML = `<span class="sn-profile-swatch" style="background:${sample.color}"></span>${prefix}${escHtml(formatEleFt(sample.eleM))} · ${degStr} · ${escHtml(formatDist(sample.distM))}`;
        }

        if (window.SkiNavMap && typeof window.SkiNavMap.setScrubMarker === 'function') {
          let ll = null;
          if (model.type === 'trail' && state && state.inspectedFeature && typeof window.SkiNavMap.getTrailCoords === 'function') {
            const coords = window.SkiNavMap.getTrailCoords(state.inspectedFeature.id);
            ll = interpolateCoordsAtFrac(coords, frac);
          } else if (model.type === 'route' && sample.distAlongRouteM != null) {
            const rt = (state && state.activeNav && state.activeNav.route) || (state && state.previewRoute) || null;
            if (rt && rt.routeGeoJson) {
              ll = interpolateRouteCoordsAtDist(rt.routeGeoJson, sample.distAlongRouteM);
            }
          }
          if (ll) window.SkiNavMap.setScrubMarker(ll[0], ll[1], sample.kind === 'lift' ? '#EF4444' : sample.color);
        }
      };

      const clearScrub = () => {
        cursor.style.display = 'none';
        dot.style.display = 'none';
        readout.innerHTML = model.defaultReadoutHtml;
        if (window.SkiNavMap && typeof window.SkiNavMap.clearScrubMarker === 'function') {
          window.SkiNavMap.clearScrubMarker();
        }
      };

      plot.addEventListener('pointerdown', (ev) => {
        if (!active) activeProfileScrubCount += 1;
        active = true;
        moved = false;
        suppressClick = false;
        downX = ev.clientX;
        downY = ev.clientY;
        updateAt(ev.clientX);
      });

      plot.addEventListener('pointermove', (ev) => {
        if (active) {
          if (Math.abs(ev.clientX - downX) > 6 || Math.abs(ev.clientY - downY) > 6) {
            moved = true;
          }
          updateAt(ev.clientX);
        } else if (ev.pointerType === 'mouse') {
          updateAt(ev.clientX);
        }
      });

      const endScrub = () => {
        if (!active) return;
        if (moved) suppressClick = true;
        active = false;
        moved = false;
        activeProfileScrubCount = Math.max(0, activeProfileScrubCount - 1);
        if (activeProfileScrubCount === 0 && pendingProfileScrubRender) {
          pendingProfileScrubRender = false;
          render(true);
        }
      };
      plot.addEventListener('pointerup', endScrub);
      plot.addEventListener('pointercancel', endScrub);
      plot.addEventListener('pointerleave', (ev) => {
        if (ev.pointerType === 'mouse' && !active) {
          clearScrub();
        }
      });
      plot.addEventListener('click', (ev) => {
        if (suppressClick) {
          suppressClick = false;
          ev.stopPropagation();
          ev.preventDefault();
        }
      }, true);
    });
  }

  function syncSearchFilterBar(overlayEl) {
    if (!overlayEl) return;
    const st = (state && state.status) || {};
    const hasGroomed = Array.isArray(st.groomedTrailKeys) && st.groomedTrailKeys.length > 0;
    const wantBar = hasGroomed && searchCategory === 'trails';
    let bar = overlayEl.querySelector('.sn-search-filter-bar');
    if (wantBar) {
      if (!bar) {
        bar = htmlToEl(`
          <div class="sn-search-filter-bar">
            <button type="button" class="sn-seg-btn ${searchGroomedOnly ? 'is-active' : ''}" data-act="toggle-search-groomed">Groomed only</button>
          </div>
        `);
        const resultsEl = overlayEl.querySelector('#sn-search-results');
        if (bar && resultsEl) overlayEl.insertBefore(bar, resultsEl);
      } else {
        const btn = bar.querySelector('[data-act="toggle-search-groomed"]');
        if (btn) btn.classList.toggle('is-active', searchGroomedOnly);
      }
    } else if (bar) {
      bar.remove();
    }
  }

  function patchSearchResultsOnly(slideDir = 'none') {
    const overlayEl = getLiveOverlay('search');
    if (!overlayEl) return;
    if (isOverlaySwipingBack && (!slideDir || slideDir === 'none')) {
      pendingOverlayPatchDuringSwipe = true;
      return;
    }
    syncSearchFilterBar(overlayEl);
    const container = overlayEl.querySelector('#sn-search-results');
    if (container) {
      const nextHtml = buildSearchResultsHtml();
      const changed = setHtmlIfChanged(container, nextHtml);
      if (slideDir && slideDir !== 'none') {
        container.scrollTop = 0;
        applyTabSlideAnimation(container, slideDir);
      } else if (changed && !searchQuery) {
        // Keep current scroll on unchanged query ticks
      }
    }
    const clearBtn = overlayEl.querySelector('#sn-search-clear');
    if (clearBtn) clearBtn.classList.toggle('sn-hidden', !searchQuery);
  }

  function patchRightRailInPlace() {
    const rail = stageLayer.querySelector('.sn-right-rail:not([data-closing])');
    if (rail) {
      setHtmlIfChanged(rail, renderRightRailInnerHtml());
      applyBearingToRail(rail);
    }
  }

  function patchExploreInPlace() {
    const status = getStatusPillInfo();
    const topStack = stageLayer.querySelector('.sn-top-stack:not([data-closing])');
    if (topStack) {
      const dot = topStack.querySelector('.sn-status-chip .sn-dot');
      const nextDotCls = `sn-dot ${status.dotClass}`;
      if (dot && dot.className !== nextDotCls) dot.className = nextDotCls;
      const label = topStack.querySelector('[data-status-label]');
      if (label && label.textContent !== status.label) label.textContent = status.label;
      const liftsLbl = topStack.querySelector('[data-lifts-chip-label]');
      const nextLiftsText = `Lifts ${status.open}/${status.total}`;
      if (liftsLbl && liftsLbl.textContent !== nextLiftsText) liftsLbl.textContent = nextLiftsText;
      const placeholder = topStack.querySelector('.sn-search-placeholder');
      const nextPlaceholder = `Search ${catalog.shortName || 'Bear Valley'}…`;
      if (placeholder && placeholder.textContent !== nextPlaceholder) placeholder.textContent = nextPlaceholder;
    }
    patchRightRailInPlace();
    const liveLegend = stageLayer.querySelector('.sn-map-radar-legend:not([data-closing])');
    if (trailColorMode === 'steepness') {
      if (!liveLegend) {
        const el = htmlToEl(renderMapRadarLegendHtml());
        const bottomBar = stageLayer.querySelector('.sn-bottom-bar:not([data-closing])');
        if (el) {
          if (bottomBar) stageLayer.insertBefore(el, bottomBar);
          else stageLayer.appendChild(el);
        }
      }
    } else if (liveLegend) {
      animateExitAndRemove(liveLegend, { maxWaitMs: 180 });
    }
  }

  function patchPlaceInPlace() {
    const f = state && state.inspectedFeature;
    if (!f) return;
    const sheetEl = stageLayer.querySelector('[data-sheet="place"]:not([data-closing])');
    if (!sheetEl) return false;
    const nextKey = `${f.kind}:${f.id}`;
    const prevKey = sheetEl.getAttribute('data-feature-key');
    const contentEl = sheetEl.querySelector('.sn-sheet-content');
    sheetEl.setAttribute('data-feature-key', nextKey);
    sheetEl.setAttribute('aria-label', f.title || '');
    sheetEl.classList.toggle('is-half', placeDetent === 'half');
    if (contentEl) {
      if (activeProfileScrubCount > 0) {
        pendingProfileScrubRender = true;
        return true;
      }
      const nextHtml = renderPlaceSheetContentHtml(f);
      if (setHtmlIfChanged(contentEl, nextHtml)) {
        if (prevKey !== nextKey) contentEl.scrollTop = 0;
        wireProfileScrub(contentEl);
      }
    }
    return true;
  }

  function patchDirectionsInPlace() {
    const r = state && state.previewRoute;
    const tgt = state && state.previewTarget;
    if (!r && !tgt) return;
    const prefs = (state && state.prefs) || {};
    const dirCard = stageLayer.querySelector('.sn-top-stack:not([data-closing]) .sn-dir-card');
    const sheetEl = stageLayer.querySelector('[data-sheet="directions"]:not([data-closing])');
    if (!dirCard || !sheetEl) return false;

    const fieldsEl = dirCard.querySelector('.sn-dir-fields');
    if (fieldsEl) setHtmlIfChanged(fieldsEl, renderDirectionsFieldsHtml());

    const optBarEl = dirCard.querySelector('.sn-dir-options-bar');
    if (optBarEl) setHtmlIfChanged(optBarEl, renderDirectionsOptionsBarHtml());

    const existingPanel = dirCard.querySelector('.sn-options-panel');
    if (previewOptionsOpen) {
      const nextPanelHtml = renderDirectionsOptionsPanelInnerHtml(prefs);
      if (existingPanel && !existingPanel._collapsing) {
        setHtmlIfChanged(existingPanel, nextPanelHtml);
      } else if (!existingPanel) {
        const panel = document.createElement('div');
        panel.className = 'sn-options-panel';
        panel._lastHtml = nextPanelHtml;
        panel.innerHTML = nextPanelHtml;
        dirCard.appendChild(panel);
      }
    } else if (existingPanel && !existingPanel._collapsing) {
      existingPanel.remove();
    }

    sheetEl.classList.toggle('is-expanded', previewDetent === 'expanded' && Boolean(r));
    const contentEl = sheetEl.querySelector('.sn-sheet-content');
    if (contentEl) {
      if (activeProfileScrubCount > 0) {
        pendingProfileScrubRender = true;
        return true;
      }
      const prevScroll = contentEl.scrollTop;
      const nextHtml = renderDirectionsSheetContentHtml();
      if (setHtmlIfChanged(contentEl, nextHtml)) {
        contentEl.scrollTop = prevScroll;
        wireProfileScrub(contentEl);
      }
    }
    return true;
  }

  function patchArrivalInPlace() {
    const arr = state && state.arrivalInfo;
    if (!arr) return;
    patchRightRailInPlace();
    const sheetEl = stageLayer.querySelector('[data-sheet="arrival"]:not([data-closing])');
    if (!sheetEl) return false;
    const contentEl = sheetEl.querySelector('.sn-sheet-content');
    if (contentEl) {
      const prevScroll = contentEl.scrollTop;
      const nextHtml = renderArrivalSheetContentHtml(arr);
      if (setHtmlIfChanged(contentEl, nextHtml)) {
        contentEl.scrollTop = prevScroll;
      }
    }
    return true;
  }

  function patchActiveNavInPlace() {
    const nav = state && state.activeNav;
    if (!nav) return;
    const card = stageLayer.querySelector('.sn-top-stack:not([data-closing]) .sn-maneuver-card');
    const navBottom = stageLayer.querySelector('.sn-nav-bottom:not([data-closing])');
    if (!card || !navBottom) return false;

    const cur = nav.currentStep || { action: 'CONTINUE', title: 'Continue on route', subtitle: '' };
    const nxt = nav.nextStep || null;
    const isOff = nav.motionState === 'OFF_ROUTE_PENDING';
    const isLift = Boolean(nav.activeLiftId) || nav.motionState === 'RIDING_LIFT';
    const route = nav.route || null;

    const arrowEl = card.querySelector('.sn-maneuver-arrow');
    if (arrowEl && arrowEl.getAttribute('data-action') !== String(cur.action || '')) {
      arrowEl.setAttribute('data-action', String(cur.action || ''));
      arrowEl.innerHTML = I.navArrow(cur.action, 36);
    }
    const distEl = card.querySelector('.sn-maneuver-dist');
    if (distEl) distEl.textContent = formatDist(nav.distanceToNextStepM);
    const titleEl = card.querySelector('.sn-maneuver-title');
    if (titleEl) titleEl.textContent = cur.title || '';

    const thenRow = card.querySelector('.sn-maneuver-then');
    if (thenRow) {
      const thenText = thenRow.querySelector('.sn-maneuver-then-text');
      if (thenText) thenText.textContent = nxt ? `Then: ${nxt.title}` : 'Heading to destination';
      const oldPill = thenRow.querySelector('.sn-nav-pill-state');
      const pillText = isOff ? 'Off route' : (isLift && nav.liftEtaSec != null ? `Lift ${formatEtaMin(nav.liftEtaSec)}` : '');
      if (pillText) {
        if (oldPill) {
          oldPill.textContent = pillText;
          oldPill.classList.toggle('is-off', isOff);
        } else {
          const pill = document.createElement('span');
          pill.className = `sn-nav-pill-state${isOff ? ' is-off' : ''}`;
          pill.textContent = pillText;
          thenRow.appendChild(pill);
        }
      } else if (oldPill) {
        oldPill.remove();
      }
    }

    const liveRecenter = stageLayer.querySelector('.sn-recenter-pill:not([data-closing])');
    if (followPaused) {
      if (!liveRecenter) {
        const pillEl = htmlToEl(renderRecenterPillHtml());
        if (pillEl) stageLayer.insertBefore(pillEl, navBottom);
      }
    } else if (liveRecenter) {
      animateExitAndRemove(liveRecenter, { maxWaitMs: 180 });
    }

    const etaEl = navBottom.querySelector('.sn-nav-eta');
    if (etaEl) {
      setHtmlIfChanged(
        etaEl,
        `${escHtml(formatEtaMin(nav.remainingDurationSec))} <span style="color:var(--text-secondary);font-size:15px">· ${escHtml(formatDist(nav.remainingDistanceM))}</span>`,
      );
    }
    const etaSubEl = navBottom.querySelector('.sn-nav-eta-sub');
    if (etaSubEl) {
      const nextSub = nav.arrivalLocal && nav.closeTimeLocal
        ? `Arrive ${nav.arrivalLocal} · lifts close ${nav.closeTimeLocal}`
        : ((route && route.destinationLabel) || '');
      if (etaSubEl.textContent !== nextSub) etaSubEl.textContent = nextSub;
    }

    const progressInfo = computeNavProgressInfo(nav);
    const existingStrip = navBottom.querySelector('.sn-nav-progress-strip');
    if (progressInfo) {
      if (existingStrip && existingStrip.getAttribute('data-route-key') === progressInfo.cacheKey) {
        const dimEl = existingStrip.querySelector('.sn-nav-progress-dim');
        const cursorEl = existingStrip.querySelector('.sn-nav-progress-cursor');
        if (dimEl) dimEl.style.width = `${progressInfo.pct.toFixed(1)}%`;
        if (cursorEl) cursorEl.style.left = `${progressInfo.pct.toFixed(1)}%`;
      } else {
        const nextStrip = htmlToEl(renderNavProgressStripHtml(progressInfo));
        if (existingStrip && nextStrip) {
          existingStrip.replaceWith(nextStrip);
        } else if (nextStrip) {
          const controls = navBottom.querySelector('.sn-nav-controls');
          const bottomMain = navBottom.querySelector('.sn-nav-bottom-main');
          if (bottomMain && controls) bottomMain.insertBefore(nextStrip, controls);
        }
      }
    } else if (existingStrip) {
      existingStrip.remove();
    }

    const stepsBtn = navBottom.querySelector('[data-act="toggle-nav-steps"]');
    if (stepsBtn) {
      stepsBtn.classList.toggle('is-primary', navStepsOpen);
      const chev = stepsBtn.querySelector('.sn-chev-rot');
      if (chev) chev.classList.toggle('is-open', navStepsOpen);
    }

    const drawer = navBottom.querySelector('.sn-nav-steps-drawer');
    if (navStepsOpen) {
      if (drawer && !drawer._collapsing) {
        const voiceOn = Boolean(state && state.voiceEnabled);
        const voiceBtn = drawer.querySelector('[data-act="toggle-voice"]');
        if (voiceBtn) {
          voiceBtn.classList.toggle('is-primary', voiceOn);
          setHtmlIfChanged(voiceBtn, `${voiceOn ? I.voiceOn(16) : I.voiceOff(16)}<span>${voiceOn ? 'Voice on' : 'Muted'}</span>`);
        }
        const sig = getNavDrawerContentSig(nav);
        if (drawer.getAttribute('data-content-sig') !== sig) {
          if (activeProfileScrubCount > 0) {
            pendingProfileScrubRender = true;
          } else {
            const prevScroll = drawer.scrollTop;
            drawer.setAttribute('data-content-sig', sig);
            const bodyEl = drawer.querySelector('.sn-nav-drawer-body');
            if (bodyEl) {
              bodyEl.innerHTML = renderNavStepsDrawerBodyHtml(nav);
              wireProfileScrub(drawer);
            }
            drawer.scrollTop = prevScroll;
          }
        }
      } else if (!drawer) {
        const nextDrawer = htmlToEl(renderNavStepsDrawerHtml(nav));
        if (nextDrawer) {
          navBottom.appendChild(nextDrawer);
          wireProfileScrub(nextDrawer);
          wireStepsDrawerDrag(nextDrawer);
        }
      }
    } else if (drawer && !drawer._collapsing) {
      drawer.remove();
    }

    syncNavBottomHeight();
    return true;
  }

  function syncStageLayer() {
    const mode = currentScreenMode();
    if (mode === mountedStageMode) {
      let patched = true;
      if (mode === 'explore') patchExploreInPlace();
      else if (mode === 'place') patched = patchPlaceInPlace() !== false;
      else if (mode === 'directions') patched = patchDirectionsInPlace() !== false;
      else if (mode === 'activeNav') patched = patchActiveNavInPlace() !== false;
      else if (mode === 'arrival') patched = patchArrivalInPlace() !== false;
      if (patched) return;
    }

    stageSeq += 1;
    const seq = stageSeq;
    cancelActiveSheetDrag();
    activeProfileScrubCount = 0;
    pendingProfileScrubRender = false;
    if (activeBackGesture && activeBackGesture.kind !== 'overlay') {
      clearBackGestureTarget(false);
    }
    detachNavBottomResizeObserver();
    if (window.SkiNavMap && typeof window.SkiNavMap.clearScrubMarker === 'function') {
      window.SkiNavMap.clearScrubMarker();
    }
    activeProfileModels = {};

    if (mode === 'activeNav') {
      previewOptionsOpen = false;
      previewDetent = 'peek';
      placeDetent = 'peek';
    }

    const outgoing = Array.from(stageLayer.children).filter((el) => !el.hasAttribute('data-closing'));
    for (const el of outgoing) {
      if (el.matches('.sn-sheet, .sn-top-stack, .sn-bottom-bar, .sn-nav-bottom, .sn-recenter-pill, .sn-map-radar-legend')) {
        animateExitAndRemove(el, {
          maxWaitMs: 200,
          onDone: () => {
            if (seq !== stageSeq) return;
          },
        });
      } else {
        el.remove();
      }
    }

    let html = '';
    if (mode === 'activeNav') html = renderActiveNav();
    else if (mode === 'directions') html = renderDirections();
    else if (mode === 'place') html = renderPlaceSheet();
    else if (mode === 'arrival') html = renderArrivalCard();
    else html = renderExplore();

    const frag = htmlToFragment(html);
    const newSheets = Array.from(frag.querySelectorAll('.sn-sheet'));
    if (!isInstantMotion()) {
      for (const sh of newSheets) sh.classList.add('is-entering');
    }
    stageLayer.appendChild(frag);

    if (!isInstantMotion() && newSheets.length > 0) {
      for (const sh of newSheets) void sh.offsetHeight;
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          if (seq !== stageSeq) return;
          for (const sh of newSheets) sh.classList.remove('is-entering');
        });
      } else {
        for (const sh of newSheets) sh.classList.remove('is-entering');
      }
    }

    mountedStageMode = mode;

    // Seed _lastHtml caches on freshly mounted containers so subsequent identical applyState ticks are no-ops
    const rail = stageLayer.querySelector('.sn-right-rail:not([data-closing])');
    if (rail) {
      rail._lastHtml = renderRightRailInnerHtml();
      applyBearingToRail(rail);
    }

    const placeSheet = stageLayer.querySelector('[data-sheet="place"]:not([data-closing])');
    if (placeSheet) {
      const contentEl = placeSheet.querySelector('.sn-sheet-content');
      if (contentEl && state && state.inspectedFeature) {
        contentEl._lastHtml = renderPlaceSheetContentHtml(state.inspectedFeature);
      }
      wireSheetDrag(placeSheet, 'place');
    }

    const dirSheet = stageLayer.querySelector('[data-sheet="directions"]:not([data-closing])');
    if (dirSheet) {
      const dirCard = stageLayer.querySelector('.sn-top-stack:not([data-closing]) .sn-dir-card');
      if (dirCard) {
        const fieldsEl = dirCard.querySelector('.sn-dir-fields');
        if (fieldsEl) fieldsEl._lastHtml = renderDirectionsFieldsHtml();
        const optBarEl = dirCard.querySelector('.sn-dir-options-bar');
        if (optBarEl) optBarEl._lastHtml = renderDirectionsOptionsBarHtml();
        const optPanel = dirCard.querySelector('.sn-options-panel');
        if (optPanel) optPanel._lastHtml = renderDirectionsOptionsPanelInnerHtml((state && state.prefs) || {});
      }
      const contentEl = dirSheet.querySelector('.sn-sheet-content');
      if (contentEl) contentEl._lastHtml = renderDirectionsSheetContentHtml();
      wireSheetDrag(dirSheet, 'directions');
    }

    const arrivalSheet = stageLayer.querySelector('[data-sheet="arrival"]:not([data-closing])');
    if (arrivalSheet) {
      const contentEl = arrivalSheet.querySelector('.sn-sheet-content');
      if (contentEl && state && state.arrivalInfo) {
        contentEl._lastHtml = renderArrivalSheetContentHtml(state.arrivalInfo);
      }
      wireSheetDrag(arrivalSheet, 'arrival');
    }

    if (mode === 'activeNav') {
      const navBottom = stageLayer.querySelector('.sn-nav-bottom:not([data-closing])');
      attachNavBottomResizeObserver(navBottom);
      const drawer = navBottom ? navBottom.querySelector('.sn-nav-steps-drawer') : null;
      if (drawer) wireStepsDrawerDrag(drawer);
    }

    wireProfileScrub(stageLayer);
  }

  function syncOverlayLayer(preserveFocus = false, closeEdge = undefined) {
    if (activeOverlay === mountedOverlayKind) {
      if (activeOverlay === null) return;
      const liveOverlay = getLiveOverlay();
      if (!liveOverlay) {
        mountedOverlayKind = null;
      } else {
        if (isOverlaySwipingBack) {
          pendingOverlayPatchDuringSwipe = true;
          return;
        }
        if (activeOverlay === 'search') {
          patchSearchResultsOnly();
          return;
        }
        if (activeOverlay === 'layers') {
          const activeEl = document.activeElement;
          if (
            preserveFocus &&
            activeEl &&
            liveOverlay.contains(activeEl) &&
            (activeEl.id === 'sn-worker-url' || activeEl.id === 'sn-flag-note')
          ) {
            return;
          }
          const bodyEl = liveOverlay.querySelector('.sn-scroll-body');
          if (bodyEl) {
            const prevScroll = bodyEl.scrollTop;
            const nextHtml = renderLayersBodyHtml();
            if (setHtmlIfChanged(bodyEl, nextHtml)) {
              bodyEl.scrollTop = prevScroll;
            }
          }
          liveOverlay.querySelectorAll('.sn-tab').forEach((tabBtn) => {
            tabBtn.classList.toggle('is-active', tabBtn.getAttribute('data-tab') === layersTab);
          });
          return;
        }
        if (activeOverlay === 'startPicker') {
          const bodyEl = liveOverlay.querySelector('.sn-scroll-body');
          const nextOverlay = htmlToEl(renderStartPickerOverlay());
          const nextBody = nextOverlay ? nextOverlay.querySelector('.sn-scroll-body') : null;
          if (bodyEl && nextBody) {
            const prevScroll = bodyEl.scrollTop;
            if (setHtmlIfChanged(bodyEl, nextBody.innerHTML)) {
              bodyEl.scrollTop = prevScroll;
            }
          }
          return;
        }
      }
    }

    overlaySeq += 1;
    const seq = overlaySeq;
    pendingOverlayPatchDuringSwipe = false;
    cancelOverlaySwipe();
    if (activeBackGesture && activeBackGesture.kind === 'overlay') {
      clearBackGestureTarget(false);
    }

    const outgoing = Array.from(overlayLayer.children).filter((el) => !el.hasAttribute('data-closing'));
    for (const el of outgoing) {
      const isOv = el.classList.contains('sn-overlay');
      const edge = isOv ? closeEdge : undefined;
      animateExitAndRemove(el, { edge, maxWaitMs: 200, stripIds: isOv });
    }

    mountedOverlayKind = activeOverlay;
    if (activeOverlay === null) return;

    const scrimEl = document.createElement('div');
    scrimEl.className = 'sn-overlay-scrim';
    scrimEl.setAttribute('data-act', 'close-overlay');
    scrimEl.setAttribute('aria-hidden', 'true');

    let overlayHtml = '';
    if (activeOverlay === 'search') overlayHtml = renderSearchOverlay();
    else if (activeOverlay === 'layers') overlayHtml = renderLayersOverlay();
    else if (activeOverlay === 'startPicker') overlayHtml = renderStartPickerOverlay();

    const overlayEl = htmlToEl(overlayHtml);
    if (!overlayEl) return;

    if (activeOverlay === 'search') {
      const resEl = overlayEl.querySelector('#sn-search-results');
      if (resEl) resEl._lastHtml = resEl.innerHTML;
    } else if (activeOverlay === 'layers') {
      const bodyEl = overlayEl.querySelector('.sn-scroll-body');
      if (bodyEl) bodyEl._lastHtml = bodyEl.innerHTML;
    }

    overlayLayer.appendChild(scrimEl);
    overlayLayer.appendChild(overlayEl);
    wireOverlaySwipeBack(overlayEl, scrimEl);

    if (activeOverlay === 'search') {
      const focusInput = () => {
        if (seq !== overlaySeq || activeOverlay !== 'search') return;
        const liveSearch = getLiveOverlay('search');
        const inp = liveSearch ? liveSearch.querySelector('#sn-search-input') : null;
        if (inp) {
          try { inp.focus({ preventScroll: true }); } catch (_e) { inp.focus(); }
        }
      };
      if (isInstantMotion()) {
        focusInput();
      } else {
        setTimeout(focusInput, 30);
      }
    }
  }

  function openOverlay(kind) {
    activeOverlay = kind;
    syncOverlayLayer(false);
    syncCanGoBack();
  }

  function closeOverlay({ edge } = {}) {
    if (activeOverlay === null) return;
    activeOverlay = null;
    syncOverlayLayer(false, edge);
    syncCanGoBack();
    applySettledPadding(false);
  }

  function render(preserveSearchInput = false) {
    syncStageLayer();
    syncOverlayLayer(preserveSearchInput);
    syncToastLayer();
    syncCanGoBack();

    if (activeOverlay === null) {
      applySettledPadding(false);
    }
  }

  uiRoot.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');

    switch (act) {
      case 'open-search':
        haptic('tick');
        searchMode = 'navigate';
        searchCategory = btn.getAttribute('data-cat') || 'all';
        openOverlay('search');
        break;
      case 'open-via-picker':
        haptic('tick');
        searchMode = 'pickVia';
        searchCategory = 'trails';
        searchQuery = '';
        openOverlay('search');
        break;
      case 'toggle-search-groomed':
        haptic('tick');
        searchGroomedOnly = !searchGroomedOnly;
        patchSearchResultsOnly();
        break;
      case 'ski-full-run':
        if (state && state.inspectedFeature && state.inspectedFeature.kind === 'trail' && state.inspectedFeature.isOpen) {
          haptic('confirm');
          lastDismissedSheet = null;
          previewDetent = 'peek';
          previewOptionsOpen = false;
          send({ type: 'skiFullRun', trailId: state.inspectedFeature.id });
        }
        break;
      case 'clear-via':
        haptic('tick');
        send({ type: 'clearViaStop' });
        break;
      case 'reset-auto-start':
        haptic('tick');
        send({ type: 'setCustomStart', nodeId: null });
        break;
      case 'dismiss-arrival':
        haptic('tick');
        dismissSheetAnimated(stageLayer.querySelector('[data-sheet="arrival"]:not([data-closing])'), 'arrival');
        break;
      case 'arrival-pick': {
        haptic('confirm');
        lastDismissedSheet = null;
        const arr = state && state.arrivalInfo;
        const destId = btn.getAttribute('data-dest-id');
        const destLabel = btn.getAttribute('data-dest-label');
        const viaNode = btn.getAttribute('data-via-node');
        const viaLabel = btn.getAttribute('data-via-label');
        const viaTrail = btn.getAttribute('data-via-trail');
        send({ type: 'dismissArrival' });
        if (arr && destId) {
          previewDetent = 'peek';
          previewOptionsOpen = false;
          send({
            type: 'previewRoute',
            destNodeId: destId,
            destLabel,
            overrideStartId: arr.destinationNodeId,
            viaStop: viaNode ? { nodeId: viaNode, label: viaLabel, trailId: viaTrail || null } : null,
          });
        }
        break;
      }
      case 'set-trail-color': {
        haptic('tick');
        const nextMode = btn.getAttribute('data-mode') || 'difficulty';
        trailColorMode = nextMode === 'steepness' || nextMode === 'groomed' ? nextMode : 'difficulty';
        try { window.localStorage.setItem('skinav.ui.trailColorMode', trailColorMode); } catch (_e) {}
        syncMapFromState();
        render();
        break;
      }
      case 'open-status':
        haptic('tick');
        layersTab = 'closures';
        openOverlay('layers');
        break;
      case 'open-layers':
        haptic('tick');
        layersTab = 'map';
        openOverlay('layers');
        break;
      case 'open-flag':
        haptic('tick');
        layersTab = 'flag';
        openOverlay('layers');
        break;
      case 'close-overlay':
        haptic('tick');
        searchMode = 'navigate';
        closeOverlay();
        break;
      case 'clear-search': {
        searchQuery = '';
        const liveSearch = getLiveOverlay('search');
        const inp = liveSearch ? liveSearch.querySelector('#sn-search-input') : null;
        if (inp) {
          inp.value = '';
          try { inp.focus({ preventScroll: true }); } catch (_e) { inp.focus(); }
        }
        patchSearchResultsOnly();
        break;
      }
      case 'search-tab': {
        haptic('tick');
        const prevCat = searchCategory;
        const nextCat = btn.getAttribute('data-cat') || 'all';
        searchCategory = nextCat;
        const dir = computeTabSlideDirection(SEARCH_TAB_ORDER, prevCat, nextCat);
        overlayLayer.querySelectorAll('.sn-overlay[data-overlay="search"]:not([data-closing]) .sn-tab').forEach((el) => {
          el.classList.toggle('is-active', el.getAttribute('data-cat') === searchCategory);
        });
        patchSearchResultsOnly(dir);
        break;
      }
      case 'pick-item': {
        haptic('confirm');
        const kind = btn.getAttribute('data-kind');
        const id = btn.getAttribute('data-id');
        const wasVia = searchMode === 'pickVia';
        searchMode = 'navigate';
        closeOverlay();
        if (wasVia) {
          const item = catalog.items.find((it) => it.kind === kind && it.id === id);
          if (item) {
            send({
              type: 'setViaStop',
              viaStop: {
                nodeId: item.routeNodeId,
                label: item.name,
                trailId: item.kind === 'trail' ? item.id : null,
              },
            });
          }
          break;
        }
        lastDismissedSheet = null;
        placeDetent = 'peek';
        send({ type: 'selectCatalogItem', kind, id });
        break;
      }
      case 'dismiss-inspect':
        haptic('tick');
        dismissSheetAnimated(stageLayer.querySelector('[data-sheet="place"]:not([data-closing])'), 'place');
        break;
      case 'preview-route':
        if (state && state.inspectedFeature) {
          haptic('confirm');
          lastDismissedSheet = null;
          previewDetent = 'peek';
          previewOptionsOpen = false;
          send({
            type: 'previewRoute',
            destNodeId: state.inspectedFeature.routeNodeId,
            destLabel: state.inspectedFeature.title,
          });
        }
        break;
      case 'place-start':
        if (state && state.inspectedFeature) {
          haptic('confirm');
          lastDismissedSheet = null;
          send({
            type: 'startNavigation',
            destNodeId: state.inspectedFeature.routeNodeId,
            destLabel: state.inspectedFeature.title,
            simulate: false,
          });
        }
        break;
      case 'toggle-inspected-closed':
        haptic('tick');
        send({ type: 'toggleInspectedClosed' });
        break;
      case 'back-to-lodge':
        haptic('confirm');
        lastDismissedSheet = null;
        previewDetent = 'peek';
        previewOptionsOpen = false;
        send({ type: 'previewBackToLodge' });
        break;
      case 'dismiss-preview':
        haptic('tick');
        dismissSheetAnimated(stageLayer.querySelector('[data-sheet="directions"]:not([data-closing])'), 'directions');
        break;
      case 'open-start-picker':
        haptic('tick');
        openOverlay('startPicker');
        break;
      case 'pick-start': {
        haptic('confirm');
        const rawNodeId = btn.getAttribute('data-node-id');
        closeOverlay();
        send({ type: 'setCustomStart', nodeId: rawNodeId ? rawNodeId : null });
        break;
      }
      case 'toggle-preview-options':
        haptic('tick');
        togglePreviewOptionsPanel(!previewOptionsOpen);
        break;
      case 'toggle-preview-steps':
        haptic('tick');
        setSheetDetent('directions', previewDetent === 'expanded' ? 'peek' : 'expanded');
        break;
      case 'pref-diff':
        haptic('tick');
        send({ type: 'updatePreferences', maxDifficulty: btn.getAttribute('data-val') });
        break;
      case 'pref-toggle': {
        haptic('tick');
        const key = btn.getAttribute('data-key');
        const cur = Boolean(state && state.prefs && state.prefs[key]);
        const patch = { type: 'updatePreferences' };
        patch[key] = !cur;
        send(patch);
        break;
      }
      case 'pref-priority':
        haptic('tick');
        send({ type: 'updatePreferences', priority: btn.getAttribute('data-val') });
        break;
      case 'pref-rider':
        haptic('tick');
        send({ type: 'updatePreferences', riderMode: btn.getAttribute('data-val') });
        break;
      case 'profile-mode':
        haptic('tick');
        profileChartMode = btn.getAttribute('data-mode') === 'grade' ? 'grade' : 'altitude';
        render();
        break;
      case 'select-alt':
        haptic('tick');
        send({ type: 'selectAlternate', idx: Number(btn.getAttribute('data-idx')) });
        break;
      case 'pref-crowd':
        haptic('tick');
        send({ type: 'updatePreferences', crowdLevel: btn.getAttribute('data-val') });
        break;
      case 'start-nav':
        haptic('confirm');
        navStepsOpen = false;
        previewOptionsOpen = false;
        previewDetent = 'peek';
        placeDetent = 'peek';
        send({ type: 'startNavigation', simulate: false });
        break;
      case 'start-sim':
        haptic('confirm');
        navStepsOpen = false;
        previewOptionsOpen = false;
        previewDetent = 'peek';
        placeDetent = 'peek';
        send({ type: 'startNavigation', simulate: true });
        break;
      case 'stop-nav':
        haptic('reject');
        navStepsOpen = false;
        send({ type: 'stopNavigation' });
        break;
      case 'toggle-nav-steps':
        haptic('tick');
        toggleNavStepsDrawer(!navStepsOpen);
        break;
      case 'mark-seg-closed':
        haptic('reject');
        send({ type: 'markCurrentSegmentClosed' });
        break;
      case 'force-reroute':
        haptic('tick');
        send({ type: 'forceReroute' });
        break;
      case 'toggle-voice':
        haptic('tick');
        send({ type: 'toggleVoice' });
        break;
      case 'recenter':
        haptic('tick');
        followPaused = false;
        if (window.SkiNavMap) window.SkiNavMap.locateGps();
        render();
        break;
      case 'focus-step': {
        haptic('tick');
        const idx = Number(btn.getAttribute('data-step-idx'));
        const route = state && state.activeNav && state.activeNav.route
          ? state.activeNav.route
          : state && state.previewRoute;
        const step = route && Array.isArray(route.steps) ? route.steps[idx] : null;
        if (step && Number.isFinite(step.lon) && Number.isFinite(step.lat) && window.SkiNavMap) {
          window.SkiNavMap.focusPoint(step.lon, step.lat, 15.6);
        }
        break;
      }
      case 'cycle-compass':
        haptic('tick');
        send({ type: 'cycleCompassMode' });
        break;
      case 'toggle-3d':
        haptic('tick');
        send({ type: 'toggle3d' });
        break;
      case 'locate':
        haptic('tick');
        send({ type: 'locate' });
        if (window.SkiNavMap) window.SkiNavMap.locateGps();
        break;
      case 'layers-tab': {
        haptic('tick');
        const prevTab = layersTab;
        const nextTab = btn.getAttribute('data-tab') || 'map';
        layersTab = nextTab;
        const dir = computeTabSlideDirection(LAYERS_TAB_ORDER, prevTab, nextTab);
        const liveOverlay = overlayLayer.querySelector('.sn-overlay[data-overlay="layers"]:not([data-closing])');
        if (liveOverlay) {
          liveOverlay.querySelectorAll('.sn-tab').forEach((el) => {
            el.classList.toggle('is-active', el.getAttribute('data-tab') === layersTab);
          });
          const bodyEl = liveOverlay.querySelector('.sn-scroll-body');
          if (bodyEl) {
            const nextHtml = renderLayersBodyHtml();
            bodyEl._lastHtml = nextHtml;
            bodyEl.innerHTML = nextHtml;
            bodyEl.scrollTop = 0;
            applyTabSlideAnimation(bodyEl, dir);
          }
        } else {
          render();
        }
        break;
      }
      case 'set-theme':
        haptic('tick');
        send({ type: 'setMapThemeMode', mode: btn.getAttribute('data-mode') || 'AUTO' });
        break;
      case 'toggle-lift':
        haptic('tick');
        send({ type: 'toggleLiftManual', statusKey: btn.getAttribute('data-key') });
        break;
      case 'toggle-trail':
        haptic('tick');
        send({ type: 'toggleTrailManual', statusKey: btn.getAttribute('data-key') });
        break;
      case 'clear-manual':
        haptic('tick');
        send({ type: 'clearManualOverrides' });
        break;
      case 'save-worker-url':
        haptic('confirm');
        workerUrlDirty = false;
        send({ type: 'saveWorkerUrl', url: workerUrlDraft });
        break;
      case 'refresh-status':
        haptic('tick');
        send({ type: 'refreshStatus' });
        break;
      case 'req-loc':
        haptic('tick');
        send({ type: 'requestLocationPermission' });
        break;
      case 'flag-tag':
        haptic('tick');
        flagTag = btn.getAttribute('data-tag') || 'flat';
        render();
        break;
      case 'save-flag':
        haptic('confirm');
        send({ type: 'addIssueFlag', tag: flagTag, note: flagNote });
        flagNote = '';
        render();
        break;
      case 'export-flags':
        haptic('confirm');
        send({ type: 'exportIssueFlags' });
        break;
      case 'undo-action': {
        haptic('confirm');
        const kind = btn.getAttribute('data-kind');
        if (kind === 'stop_nav') send({ type: 'undoStopNavigation' });
        else if (kind === 'mark_closed') send({ type: 'undoLastClosure' });
        break;
      }
      case 'dismiss-toast':
        send({ type: 'consumeToast' });
        break;
      default:
        break;
    }
  });

  uiRoot.addEventListener('input', (ev) => {
    const t = ev.target;
    if (!t) return;
    if (t.id === 'sn-search-input') {
      searchQuery = t.value;
      patchSearchResultsOnly();
    } else if (t.id === 'sn-worker-url') {
      workerUrlDraft = t.value;
      workerUrlDirty = true;
    } else if (t.id === 'sn-flag-note') {
      flagNote = t.value;
    }
  });

  window.SkiNavApp = {
    setCatalog(nextCatalog) {
      if (nextCatalog && Array.isArray(nextCatalog.items)) {
        catalog = nextCatalog;
        if (activeOverlay === 'search') patchSearchResultsOnly();
        else render(true);
      }
    },
    applyState(nextState) {
      if (!nextState) return;
      state = nextState;
      if (!state.activeNav) {
        navStepsOpen = false;
      }
      if (!state.previewRoute && !state.previewTarget) {
        previewOptionsOpen = false;
        previewDetent = 'peek';
        if (lastDismissedSheet && lastDismissedSheet.kind === 'directions') lastDismissedSheet = null;
      }
      if (!state.inspectedFeature) {
        placeDetent = 'peek';
        if (lastDismissedSheet && lastDismissedSheet.kind === 'place') lastDismissedSheet = null;
      }
      if (!state.arrivalInfo) {
        if (lastDismissedSheet && lastDismissedSheet.kind === 'arrival') lastDismissedSheet = null;
      }
      syncMapFromState();
      render(true);
    },
  };

  function resolveTopBackTarget() {
    if (activeOverlay) {
      const el = getLiveOverlay();
      const scrimEl = overlayLayer.querySelector('.sn-overlay-scrim:not([data-closing])');
      return el ? { kind: 'overlay', el, scrimEl } : null;
    }
    if (navStepsOpen) {
      const el = stageLayer.querySelector('.sn-nav-steps-drawer');
      return el ? { kind: 'steps', el } : null;
    }
    if (state && state.activeNav) {
      return null;
    }
    if (previewOptionsOpen && state && (state.previewRoute || state.previewTarget)) {
      const el = stageLayer.querySelector('.sn-options-panel');
      return el ? { kind: 'options', el } : null;
    }
    if (state && (state.previewRoute || state.previewTarget)) {
      const el = stageLayer.querySelector('[data-sheet="directions"]:not([data-closing])');
      return el ? { kind: 'sheet', el } : null;
    }
    if (state && state.inspectedFeature) {
      const el = stageLayer.querySelector('[data-sheet="place"]:not([data-closing])');
      return el ? { kind: 'sheet', el } : null;
    }
    if (state && state.arrivalInfo) {
      const el = stageLayer.querySelector('[data-sheet="arrival"]:not([data-closing])');
      return el ? { kind: 'sheet', el } : null;
    }
    return null;
  }

  window.SkiNavUI = {
    onBackGesture(phase, progress, edge) {
      const p = Math.max(0, Math.min(1, Number(progress) || 0));
      const explicitEdge = edge === 'left' || edge === 'right' ? edge : null;

      if (phase === 'start' || phase === 'progress') {
        cancelActiveSheetDrag();
        cancelOverlaySwipe();
        let target = activeBackGesture && activeBackGesture.el && activeBackGesture.el.isConnected && !activeBackGesture.el.hasAttribute('data-closing')
          ? activeBackGesture
          : null;
        if (!target) {
          target = resolveTopBackTarget();
        }
        if (!target || !target.el) {
          clearBackGestureTarget(false);
          lastCanGoBack = null;
          return 'exit';
        }
        if (activeBackGesture && activeBackGesture.el !== target.el) {
          clearBackGestureTarget(false);
        }
        const gestureEdge = explicitEdge || (activeBackGesture ? activeBackGesture.edge : null);
        activeBackGesture = {
          kind: target.kind,
          el: target.el,
          scrimEl: target.scrimEl || null,
          edge: gestureEdge,
        };
        if (!isInstantMotion()) {
          target.el.classList.add('is-swiping-back');
          if (target.kind === 'overlay') {
            const dir = gestureEdge === 'right' ? -1 : 1;
            target.el.style.transform = `translate3d(${(dir * p * 88).toFixed(1)}px, 0, 0) scale(${(1 - p * 0.04).toFixed(4)})`;
            if (target.scrimEl) {
              target.scrimEl.classList.add('is-swiping-back');
              target.scrimEl.style.opacity = (1 - p * 0.65).toFixed(3);
            }
          } else if (target.kind === 'options') {
            target.el.style.transform = `translate3d(0, ${(p * 24).toFixed(1)}px, 0)`;
            target.el.style.opacity = (1 - p * 0.25).toFixed(3);
          } else {
            target.el.style.transform = `translate3d(0, ${(p * 76).toFixed(1)}px, 0)`;
            target.el.style.opacity = (1 - p * 0.25).toFixed(3);
          }
        }
        return 'consumed';
      }

      if (phase === 'cancel') {
        clearBackGestureTarget(false);
        return 'consumed';
      }

      if (phase === 'commit') {
        const commitEdge = explicitEdge || (activeBackGesture ? activeBackGesture.edge : null);
        clearBackGestureTarget(true);
        const res = window.SkiNavUI.handleBack({ swipeEdge: commitEdge });
        if (res === 'exit') lastCanGoBack = null;
        return res;
      }

      lastCanGoBack = null;
      return 'exit';
    },

    handleBack(opts = {}) {
      const swipeEdge = opts && (opts.swipeEdge === 'left' || opts.swipeEdge === 'right')
        ? opts.swipeEdge
        : undefined;

      if (activeOverlay === 'startPicker') {
        closeOverlay({ edge: swipeEdge });
        return 'consumed';
      }
      if (activeOverlay === 'search' || activeOverlay === 'layers') {
        if (activeOverlay === 'search') searchMode = 'navigate';
        closeOverlay({ edge: swipeEdge });
        return 'consumed';
      }
      if (navStepsOpen) {
        toggleNavStepsDrawer(false);
        return 'consumed';
      }
      if (state && state.activeNav) {
        lastCanGoBack = null;
        return 'exit';
      }
      const hasPreview = Boolean(state && (state.previewRoute || state.previewTarget));
      if (previewOptionsOpen) {
        if (hasPreview) {
          togglePreviewOptionsPanel(false);
          return 'consumed';
        }
        previewOptionsOpen = false;
      }
      if (previewDetent === 'expanded') {
        if (hasPreview) {
          setSheetDetent('directions', 'peek');
          return 'consumed';
        }
        previewDetent = 'peek';
      }
      if (hasPreview) {
        dismissSheetAnimated(stageLayer.querySelector('[data-sheet="directions"]:not([data-closing])'), 'directions');
        return 'consumed';
      }
      const hasPlace = Boolean(state && state.inspectedFeature);
      if (placeDetent === 'half') {
        if (hasPlace) {
          setSheetDetent('place', 'peek');
          return 'consumed';
        }
        placeDetent = 'peek';
      }
      if (hasPlace) {
        dismissSheetAnimated(stageLayer.querySelector('[data-sheet="place"]:not([data-closing])'), 'place');
        return 'consumed';
      }
      if (state && state.arrivalInfo) {
        dismissSheetAnimated(stageLayer.querySelector('[data-sheet="arrival"]:not([data-closing])'), 'arrival');
        return 'consumed';
      }
      lastCanGoBack = null;
      return 'exit';
    },

    openStateForTest(name, opts = {}) {
      const n = String(name || 'explore');
      cancelActiveSheetDrag();
      cancelOverlaySwipe();
      clearBackGestureTarget(false);
      lastDismissedSheet = null;
      activeOverlay = null;
      previewOptionsOpen = false;
      previewDetent = opts.expanded ? 'expanded' : 'peek';
      placeDetent = opts.half ? 'half' : 'peek';
      navStepsOpen = Boolean(opts.steps);
      followPaused = Boolean(opts.recenter);

      if (n === 'explore') {
        send({ type: 'dismissPreview' });
        send({ type: 'dismissInspect' });
        if (state && state.activeNav) send({ type: 'stopNavigation' });
        if (!opts.keepUndo) send({ type: 'consumeUndo' });
        render();
        return;
      }
      if (n === 'search') {
        searchCategory = opts.category || 'all';
        searchQuery = opts.query || '';
        activeOverlay = 'search';
        render();
        return;
      }
      if (n === 'layers') {
        layersTab = opts.tab || 'map';
        activeOverlay = 'layers';
        render();
        return;
      }
      if (n === 'place') {
        send({ type: 'selectCatalogItem', kind: opts.kind || 'trail', id: opts.id || 'grizzly-ridge' });
        render();
        return;
      }
      if (n === 'directions') {
        send({ type: 'previewBackToLodge' });
        render();
        return;
      }
      if (n === 'activeNav') {
        const wantRecenter = Boolean(opts.recenter);
        if (state && state.previewRoute) {
          send({ type: 'startNavigation', simulate: Boolean(opts.simulate) });
          followPaused = wantRecenter;
          render();
        } else {
          send({ type: 'previewBackToLodge' });
          setTimeout(() => {
            send({ type: 'startNavigation', simulate: Boolean(opts.simulate) });
            followPaused = wantRecenter;
            render();
          }, 60);
        }
        render();
      }
    },
  };

  ensureMapSubscription();
  render();
})();

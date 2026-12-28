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
    };
    return;
  }

  const params = new URLSearchParams(window.location.search);
  const snapshotMode = params.get('snapshot') === '1';
  const uiDisabled = params.get('ui') === '0' || (snapshotMode && params.get('ui') !== '1');

  if (uiDisabled) {
    document.documentElement.setAttribute('data-ui', 'off');
    window.SkiNavApp = { setCatalog() {}, applyState() {} };
    window.SkiNavUI = { handleBack: () => 'exit', openStateForTest() {} };
    return;
  }

  const I = globalThis.SkiNavIcons;
  const S = globalThis.SkiNavSearch;
  const uiRoot = document.getElementById('ui-root');
  if (!uiRoot) return;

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
  let activeRenderKey = '';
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

  function currentScreenMode() {
    if (state && state.activeNav) return 'activeNav';
    if (state && (state.previewRoute || state.previewTarget)) return 'directions';
    if (state && state.inspectedFeature) return 'place';
    if (state && state.arrivalInfo) return 'arrival';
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

  function renderRightRail(extraClass = '') {
    const is3d = state ? Boolean(state.is3dView) : true;
    const cm = (state && state.compassMode) || 'RESORT_UP';
    const compassBadge = cm === 'HEADING_UP' ? 'HDG' : cm === 'NORTH_UP' ? 'N' : '';
    const maxDiff = (state && state.prefs && state.prefs.maxDifficulty) || 'double_black';
    const shortLabels = { green: 'Easy', blue: 'Blue', black: 'Blk', double_black: '2×' };
    const diffShort = shortLabels[maxDiff] || '2×';
    return `
      <div class="sn-right-rail ${extraClass}">
        <button type="button" class="sn-rail-btn sn-diff-rail-btn ${maxDiff !== 'double_black' ? 'is-active' : ''}" data-act="open-layers" aria-label="Difficulty and routing options: ${escHtml(DIFF_DISPLAY[maxDiff] || maxDiff)}">
          ${I.diffIcon(maxDiff, 17)}
          <span class="sn-rail-sub">${escHtml(diffShort)}</span>
        </button>
        <button type="button" class="sn-rail-btn" data-act="open-layers" aria-label="Layers and resort tools">${I.layers(20)}</button>
        <button type="button" class="sn-rail-btn sn-compass-btn ${cm === 'HEADING_UP' ? 'is-active' : ''}" data-act="cycle-compass" aria-label="Compass mode: ${escHtml(cm)}">
          <span class="sn-compass-wrap" style="transform: rotate(${-bearingDeg}deg)">${I.compassNeedle(22)}</span>
          ${compassBadge ? `<span class="sn-compass-badge">${escHtml(compassBadge)}</span>` : ''}
        </button>
        <button type="button" class="sn-rail-btn sn-mode-btn ${is3d ? 'is-active' : ''}" data-act="toggle-3d" aria-label="Toggle 3D terrain">${is3d ? '3D' : '2D'}</button>
        <button type="button" class="sn-rail-btn" data-act="locate" aria-label="Locate">${I.locate(20)}</button>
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
            <span>${escHtml(status.label)}</span>
          </button>
        </div>
        <div class="sn-chip-row" role="group" aria-label="Quick categories">
          <button type="button" class="sn-cat-chip is-lifts" data-act="open-search" data-cat="lifts">${I.lift(15)}<span>Lifts ${status.open}/${status.total}</span></button>
          <button type="button" class="sn-cat-chip is-parks" data-act="open-search" data-cat="parks">${I.park(15)}<span>Parks</span></button>
          <button type="button" class="sn-cat-chip" data-act="open-search" data-cat="lodge">${I.lodge(15)}<span>Lodge</span></button>
          <button type="button" class="sn-cat-chip is-patrol" data-act="open-search" data-cat="patrol_wc">${I.patrol(15)}<span>Patrol/WC</span></button>
        </div>
      </div>
      ${renderRightRail()}
      ${trailColorMode === 'steepness' ? `
        <div class="sn-map-radar-legend" aria-label="Trail steepness color scale">
          <div class="sn-radar-bar" aria-hidden="true"></div>
          <div class="sn-radar-ticks"><span>0°</span><span>10°</span><span>20°</span><span>30°</span><span>40°+</span></div>
        </div>
      ` : ''}
      <div class="sn-bottom-bar">
        <button type="button" class="sn-cta-secondary" data-act="back-to-lodge">${I.lodge(19)}<span>Back to Lodge</span></button>
        <button type="button" class="sn-cta-primary" data-act="open-search" data-cat="all">${I.directions(20)}<span>Directions</span></button>
      </div>
    `;
  }

  function renderPlaceSheet() {
    const f = state && state.inspectedFeature;
    if (!f) return '';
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
    const sparkHtml = trailBuilt.html;

    return `
      <section class="sn-sheet ${placeDetent === 'half' ? 'is-half' : ''}" data-sheet="place" aria-label="${escHtml(f.title)}">
        <div class="sn-sheet-handle" data-handle="place" role="button" tabindex="0" aria-label="Expand or collapse place sheet"></div>
        <div class="sn-sheet-content">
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

  function renderDirections() {
    const r = state && state.previewRoute;
    const tgt = state && state.previewTarget;
    if (!r && !tgt) return '';
    const prefs = (state && state.prefs) || {};
    const viaStop = (r && r.viaStop) || (tgt && tgt.viaStop) || null;
    const destLabel = (r && r.destinationLabel) || (tgt && tgt.destLabel) || '';
    const cw = (r && r.closingWarning) || { level: 'NONE', message: '' };
    const showWarn = Boolean(r && (cw.level === 'TIGHT' || cw.level === 'MISSED'));
    const isDebug = Boolean(state && state.isDebug);
    const alts = Array.isArray(state && state.previewAlternates) ? state.previewAlternates : [];
    const selIdx = Math.max(0, Math.min(Number((state && state.selectedAltIdx) || 0), Math.max(0, alts.length - 1)));
    const riderLabel = prefs.riderMode === 'BOARD' ? 'Boarder' : 'Skier';
    const preferLabel = (PRIORITY_OPTIONS.find((p) => p.name === prefs.priority) || PRIORITY_OPTIONS[0]).label;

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
    const routeProfileHtml = routeBuilt.html;

    const viaRowHtml = viaStop
      ? `
        <div class="sn-dir-field sn-dir-via-row">
          <span class="sn-dir-label">Via</span>
          <span class="sn-dir-value">${escHtml(viaStop.label)}</span>
          <button type="button" class="sn-via-clear" data-act="clear-via" aria-label="Remove stop">${I.close(14)}</button>
        </div>
      `
      : '';

    const startVal = (state && state.customStartNodeId ? state.customStartLabel : (r && r.startLabel)) || (state && state.customStartLabel) || 'Auto (Day Lodge)';

    return `
      <div class="sn-top-stack">
        <div class="sn-dir-card">
          <div class="sn-dir-row">
            <button type="button" class="sn-icon-btn" data-act="dismiss-preview" aria-label="Back to explore">${I.back(22)}</button>
            <div class="sn-dir-fields">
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
            </div>
          </div>
          <div class="sn-dir-options-bar">
            <button type="button" class="sn-seg-btn ${previewOptionsOpen ? 'is-active' : ''}" data-act="toggle-preview-options">
              ${I.sliders(15)}
              <span>Options</span>
              ${previewOptionsOpen ? I.chevronUp(15) : I.chevronDown(15)}
            </button>
            ${!viaStop ? `<button type="button" class="sn-seg-btn" data-act="open-via-picker">+ Add stop</button>` : ''}
            <span class="sn-card-sub" style="margin-left:auto">${escHtml(riderLabel)} · ${escHtml(DIFF_DISPLAY[prefs.maxDifficulty] || '2× Black')} · ${escHtml(preferLabel)}</span>
          </div>
          ${previewOptionsOpen ? `
            <div class="sn-options-panel">
              ${renderRoutingPrefsGroupsHtml(prefs, { includeVillageSide: true })}
              <div class="sn-opt-group">
                <div class="sn-opt-label">Lift queues</div>
                <div class="sn-seg-row">
                  ${CROWD_OPTIONS.map((c) => `<button type="button" class="sn-seg-btn ${prefs.crowdLevel === c.name ? 'is-active' : ''}" data-act="pref-crowd" data-val="${c.name}">${c.label}</button>`).join('')}
                </div>
              </div>
            </div>
          ` : ''}
        </div>
      </div>

      <section class="sn-sheet ${previewDetent === 'expanded' && r ? 'is-expanded' : ''}" data-sheet="directions" aria-label="Route preview">
        <div class="sn-sheet-handle" data-handle="directions" role="button" tabindex="0" aria-label="Expand or collapse route steps"></div>
        <div class="sn-sheet-content">
          ${r ? `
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
          ` : `
            <div class="sn-unroutable-box">
              <div class="sn-notice is-danger" style="margin-top:0">${I.warning(17)}<span>${escHtml((state && state.previewError) || `No open route to ${destLabel} with current filters or closures.`)}</span></div>
              <div class="sn-sheet-actions">
                <button type="button" class="sn-btn is-primary is-lg" data-act="open-start-picker">Change start</button>
                ${state && state.customStartNodeId ? `<button type="button" class="sn-btn is-lg" data-act="reset-auto-start">Reset to Auto</button>` : ''}
                <button type="button" class="sn-btn is-lg" data-act="toggle-preview-options">Route options</button>
              </div>
            </div>
          `}
        </div>
      </section>
    `;
  }

  function renderArrivalCard() {
    const arr = state && state.arrivalInfo;
    if (!arr) return '';
    const st = (state && state.status) || {};
    const prefs = (state && state.prefs) || {};
    const suggestions = computeArrivalSuggestions(catalog.items, arr, st, prefs, catalog.primaryLodgePoiId || 'poi:day-lodge');
    return `
      ${renderRightRail()}
      <section class="sn-sheet sn-arrival-sheet" data-sheet="arrival" aria-label="Arrived">
        <div class="sn-sheet-content" style="padding-top:14px">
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
        </div>
      </section>
    `;
  }

  function renderActiveNav() {
    const nav = state && state.activeNav;
    if (!nav) return '';
    const cur = nav.currentStep || { action: 'CONTINUE', title: 'Continue on route', subtitle: '' };
    const nxt = nav.nextStep || null;
    const isOff = nav.motionState === 'OFF_ROUTE_PENDING';
    const isLift = Boolean(nav.activeLiftId) || nav.motionState === 'RIDING_LIFT';
    const route = nav.route || null;
    const routeSteps = (route && route.steps) || [];
    const voiceOn = Boolean(state && state.voiceEnabled);

    let progressStripHtml = '';
    let navProfileHtml = '';
    if (route && Array.isArray(route.profileLegs) && route.profileLegs.length > 0) {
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
      if (builtStrip && builtStrip.model) {
        const alongM = Number.isFinite(Number(nav.alongRouteM))
          ? Number(nav.alongRouteM)
          : Math.max(0, Number(route.totalDistanceM || 0) - Number(nav.remainingDistanceM || 0));
        const pct = routeAlongToXPct(builtStrip.model, alongM);
        progressStripHtml = `
          <div class="sn-nav-progress-strip" aria-hidden="true">
            ${builtStrip.svgHtml}
            <div class="sn-nav-progress-dim" style="width:${pct.toFixed(1)}%"></div>
            <div class="sn-nav-progress-cursor" style="left:${pct.toFixed(1)}%"></div>
          </div>
        `;
      }
      if (navStepsOpen) {
        const fullBuilt = buildRouteProfile(route.profileLegs, profileChartMode);
        if (fullBuilt.model) activeProfileModels.route = fullBuilt.model;
        navProfileHtml = fullBuilt.html;
      }
    }

    return `
      <div class="sn-top-stack">
        <div class="sn-maneuver-card">
          <div class="sn-maneuver-main">
            <div class="sn-maneuver-arrow">${I.navArrow(cur.action, 36)}</div>
            <div class="sn-maneuver-text">
              <div class="sn-maneuver-dist">${escHtml(formatDist(nav.distanceToNextStepM))}</div>
              <div class="sn-maneuver-title">${escHtml(cur.title)}</div>
            </div>
          </div>
          <div class="sn-maneuver-then">
            <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${nxt ? `Then: ${escHtml(nxt.title)}` : 'Heading to destination'}</span>
            ${isOff ? `<span class="sn-nav-pill-state is-off">Off route</span>` : isLift && nav.liftEtaSec != null ? `<span class="sn-nav-pill-state">Lift ${escHtml(formatEtaMin(nav.liftEtaSec))}</span>` : ''}
          </div>
        </div>
      </div>

      ${followPaused ? `<button type="button" class="sn-recenter-pill" data-act="recenter">${I.locate(18)}<span>Recenter</span></button>` : ''}

      <section class="sn-nav-bottom" aria-label="Active navigation summary">
        <div class="sn-nav-bottom-main">
          <div class="sn-nav-summary">
            <div class="sn-nav-metrics">
              <div class="sn-nav-eta">${escHtml(formatEtaMin(nav.remainingDurationSec))} <span style="color:var(--text-secondary);font-size:15px">· ${escHtml(formatDist(nav.remainingDistanceM))}</span></div>
              <div class="sn-nav-eta-sub">${nav.arrivalLocal && nav.closeTimeLocal ? `Arrive ${escHtml(nav.arrivalLocal)} · lifts close ${escHtml(nav.closeTimeLocal)}` : escHtml((route && route.destinationLabel) || '')}</div>
            </div>
            <button type="button" class="sn-nav-end-btn" data-act="stop-nav" aria-label="End navigation">${I.close(22)}</button>
          </div>
          ${progressStripHtml}
          <div class="sn-nav-controls">
            <button type="button" class="sn-btn" data-act="mark-seg-closed">${I.warning(16)}<span>Mark closed</span></button>
            <button type="button" class="sn-btn ${navStepsOpen ? 'is-primary' : ''}" data-act="toggle-nav-steps">${navStepsOpen ? I.chevronDown(16) : I.chevronUp(16)}<span>Steps</span></button>
          </div>
        </div>
        ${navStepsOpen ? `
          <div class="sn-nav-steps-drawer">
            <div class="sn-nav-drawer-tools">
              <button type="button" class="sn-btn" data-act="force-reroute">${I.refresh(16)}<span>Reroute</span></button>
              <button type="button" class="sn-btn ${voiceOn ? 'is-primary' : ''}" data-act="toggle-voice">${voiceOn ? I.voiceOn(16) : I.voiceOff(16)}<span>${voiceOn ? 'Voice on' : 'Muted'}</span></button>
            </div>
            ${navProfileHtml}
            ${renderStepsListHtml(routeSteps)}
          </div>
        ` : ''}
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

  function patchSearchResultsOnly() {
    const container = document.getElementById('sn-search-results');
    if (container) container.innerHTML = buildSearchResultsHtml();
    const clearBtn = document.getElementById('sn-search-clear');
    if (clearBtn) clearBtn.classList.toggle('sn-hidden', !searchQuery);
  }

  function wireSheetDrag(sheetEl, kind) {
    const handle = sheetEl.querySelector(`[data-handle="${kind}"]`);
    if (!handle) return;
    let dragging = false;
    let startY = 0;
    let prevY = 0;
    let prevT = 0;
    let lastDy = 0;
    let velocity = 0;
    let moved = false;

    handle.addEventListener('pointerdown', (ev) => {
      dragging = true;
      moved = false;
      startY = ev.clientY;
      prevY = ev.clientY;
      prevT = performance.now();
      lastDy = 0;
      velocity = 0;
      sheetEl.classList.add('is-dragging');
      if (handle.setPointerCapture) {
        try { handle.setPointerCapture(ev.pointerId); } catch (_e) {}
      }
    });

    handle.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const now = performance.now();
      const dt = Math.max(1, now - prevT);
      velocity = (ev.clientY - prevY) / dt;
      prevY = ev.clientY;
      prevT = now;
      lastDy = Math.max(-140, Math.min(200, ev.clientY - startY));
      if (Math.abs(lastDy) > 6) moved = true;
      sheetEl.style.transform = `translate3d(0, ${lastDy}px, 0)`;
    });

    const finish = () => {
      if (!dragging) return;
      dragging = false;
      sheetEl.classList.remove('is-dragging');
      sheetEl.style.transform = '';
      if (!moved) {
        if (kind === 'place') placeDetent = placeDetent === 'peek' ? 'half' : 'peek';
        else previewDetent = previewDetent === 'peek' ? 'expanded' : 'peek';
      } else if (lastDy < -48 || velocity < -0.35) {
        if (kind === 'place') placeDetent = 'half';
        else previewDetent = 'expanded';
      } else if (lastDy > 48 || velocity > 0.35) {
        if (kind === 'place') placeDetent = 'peek';
        else previewDetent = 'peek';
      }
      render();
      applySettledPadding(true);
    };

    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
  }

  function wireProfileScrub(rootEl) {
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

  function render(preserveSearchInput = false) {
    // Keep search input focus intact on background applyState updates
    if (preserveSearchInput && activeOverlay === 'search' && document.getElementById('sn-search-input')) {
      patchSearchResultsOnly();
      const oldToast = uiRoot.querySelector('.sn-toast');
      if (oldToast) oldToast.remove();
      const toastHtml = renderToast();
      if (toastHtml) uiRoot.insertAdjacentHTML('beforeend', toastHtml);
      return;
    }

    // Keep text input focus inside Layers Map/Flag tabs on background applyState updates
    const activeEl = document.activeElement;
    if (
      preserveSearchInput &&
      activeOverlay === 'layers' &&
      activeEl &&
      (activeEl.id === 'sn-worker-url' || activeEl.id === 'sn-flag-note')
    ) {
      return;
    }

    if (window.SkiNavMap && typeof window.SkiNavMap.clearScrubMarker === 'function') {
      window.SkiNavMap.clearScrubMarker();
    }
    activeProfileModels = {};
    const mode = currentScreenMode();
    let html = '';
    if (mode === 'activeNav') html = renderActiveNav();
    else if (mode === 'directions') html = renderDirections();
    else if (mode === 'place') html = renderPlaceSheet();
    else if (mode === 'arrival') html = renderArrivalCard();
    else html = renderExplore();

    if (activeOverlay === 'search') html += renderSearchOverlay();
    else if (activeOverlay === 'layers') html += renderLayersOverlay();
    else if (activeOverlay === 'startPicker') html += renderStartPickerOverlay();

    html += renderToast();

    const nextKey = `${mode}|${activeOverlay || ''}|${layersTab}`;
    const overlayOpenedSearch = nextKey !== activeRenderKey && activeOverlay === 'search';
    activeRenderKey = nextKey;

    uiRoot.innerHTML = html;

    const placeSheet = uiRoot.querySelector('[data-sheet="place"]');
    if (placeSheet) wireSheetDrag(placeSheet, 'place');
    const dirSheet = uiRoot.querySelector('[data-sheet="directions"]');
    if (dirSheet) wireSheetDrag(dirSheet, 'directions');
    wireProfileScrub(uiRoot);

    const navBottom = uiRoot.querySelector('.sn-nav-bottom');
    if (navBottom && navBottom.offsetHeight > 0) {
      uiRoot.style.setProperty('--sn-nav-bottom-h', `${navBottom.offsetHeight}px`);
    } else {
      uiRoot.style.removeProperty('--sn-nav-bottom-h');
    }

    if (overlayOpenedSearch) {
      const inp = document.getElementById('sn-search-input');
      if (inp) {
        setTimeout(() => {
          try { inp.focus({ preventScroll: true }); } catch (_e) { inp.focus(); }
        }, 30);
      }
    }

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
        activeOverlay = 'search';
        render();
        break;
      case 'open-via-picker':
        haptic('tick');
        searchMode = 'pickVia';
        searchCategory = 'trails';
        searchQuery = '';
        activeOverlay = 'search';
        render();
        break;
      case 'toggle-search-groomed':
        haptic('tick');
        searchGroomedOnly = !searchGroomedOnly;
        render();
        break;
      case 'ski-full-run':
        if (state && state.inspectedFeature && state.inspectedFeature.kind === 'trail' && state.inspectedFeature.isOpen) {
          haptic('confirm');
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
        send({ type: 'dismissArrival' });
        break;
      case 'arrival-pick': {
        haptic('confirm');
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
        activeOverlay = 'layers';
        render();
        break;
      case 'open-layers':
        haptic('tick');
        layersTab = 'map';
        activeOverlay = 'layers';
        render();
        break;
      case 'open-flag':
        haptic('tick');
        layersTab = 'flag';
        activeOverlay = 'layers';
        render();
        break;
      case 'close-overlay':
        haptic('tick');
        searchMode = 'navigate';
        activeOverlay = null;
        render();
        break;
      case 'clear-search': {
        searchQuery = '';
        const inp = document.getElementById('sn-search-input');
        if (inp) {
          inp.value = '';
          inp.focus();
        }
        patchSearchResultsOnly();
        break;
      }
      case 'search-tab':
        haptic('tick');
        searchCategory = btn.getAttribute('data-cat') || 'all';
        uiRoot.querySelectorAll('[data-overlay="search"] .sn-tab').forEach((el) => {
          el.classList.toggle('is-active', el.getAttribute('data-cat') === searchCategory);
        });
        patchSearchResultsOnly();
        break;
      case 'pick-item': {
        haptic('confirm');
        const kind = btn.getAttribute('data-kind');
        const id = btn.getAttribute('data-id');
        const wasVia = searchMode === 'pickVia';
        searchMode = 'navigate';
        activeOverlay = null;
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
          render();
          break;
        }
        placeDetent = 'peek';
        send({ type: 'selectCatalogItem', kind, id });
        render();
        break;
      }
      case 'dismiss-inspect':
        haptic('tick');
        placeDetent = 'peek';
        send({ type: 'dismissInspect' });
        break;
      case 'preview-route':
        if (state && state.inspectedFeature) {
          haptic('confirm');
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
        previewDetent = 'peek';
        previewOptionsOpen = false;
        send({ type: 'previewBackToLodge' });
        break;
      case 'dismiss-preview':
        haptic('tick');
        previewOptionsOpen = false;
        previewDetent = 'peek';
        send({ type: 'dismissPreview' });
        break;
      case 'open-start-picker':
        haptic('tick');
        activeOverlay = 'startPicker';
        render();
        break;
      case 'pick-start': {
        haptic('confirm');
        const rawNodeId = btn.getAttribute('data-node-id');
        activeOverlay = null;
        send({ type: 'setCustomStart', nodeId: rawNodeId ? rawNodeId : null });
        render();
        break;
      }
      case 'toggle-preview-options':
        haptic('tick');
        previewOptionsOpen = !previewOptionsOpen;
        render();
        applySettledPadding(true);
        break;
      case 'toggle-preview-steps':
        haptic('tick');
        previewDetent = previewDetent === 'expanded' ? 'peek' : 'expanded';
        render();
        applySettledPadding(true);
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
        send({ type: 'startNavigation', simulate: false });
        break;
      case 'start-sim':
        haptic('confirm');
        navStepsOpen = false;
        send({ type: 'startNavigation', simulate: true });
        break;
      case 'stop-nav':
        haptic('reject');
        navStepsOpen = false;
        send({ type: 'stopNavigation' });
        break;
      case 'toggle-nav-steps':
        haptic('tick');
        navStepsOpen = !navStepsOpen;
        render();
        applySettledPadding(true);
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
      case 'layers-tab':
        haptic('tick');
        layersTab = btn.getAttribute('data-tab') || 'map';
        render();
        break;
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
      syncMapFromState();
      render(true);
    },
  };

  window.SkiNavUI = {
    handleBack() {
      if (activeOverlay === 'startPicker') {
        activeOverlay = null;
        render();
        return 'consumed';
      }
      if (activeOverlay === 'search' || activeOverlay === 'layers') {
        if (activeOverlay === 'search') searchMode = 'navigate';
        activeOverlay = null;
        render();
        return 'consumed';
      }
      if (navStepsOpen) {
        navStepsOpen = false;
        render();
        applySettledPadding(true);
        return 'consumed';
      }
      if (state && state.activeNav) {
        return 'exit';
      }
      if (previewOptionsOpen) {
        previewOptionsOpen = false;
        render();
        applySettledPadding(true);
        return 'consumed';
      }
      if (previewDetent === 'expanded') {
        previewDetent = 'peek';
        render();
        applySettledPadding(true);
        return 'consumed';
      }
      if (state && (state.previewRoute || state.previewTarget)) {
        send({ type: 'dismissPreview' });
        return 'consumed';
      }
      if (placeDetent === 'half') {
        placeDetent = 'peek';
        render();
        applySettledPadding(true);
        return 'consumed';
      }
      if (state && state.inspectedFeature) {
        send({ type: 'dismissInspect' });
        return 'consumed';
      }
      if (state && state.arrivalInfo) {
        send({ type: 'dismissArrival' });
        return 'consumed';
      }
      return 'exit';
    },

    openStateForTest(name, opts = {}) {
      const n = String(name || 'explore');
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

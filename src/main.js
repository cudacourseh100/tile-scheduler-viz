import './style.css';
import { getWorkIdxMAndN } from './scheduler.js';

// ── palette ──
const CLUSTER_COLORS = [
  '#6366f1','#ec4899','#14b8a6','#f59e0b','#3b82f6',
  '#ef4444','#8b5cf6','#10b981','#f97316','#06b6d4',
  '#a855f7','#84cc16','#e11d48','#0ea5e9','#d946ef',
  '#22c55e','#eab308','#6d28d9','#059669','#dc2626',
  '#7c3aed','#16a34a','#ca8a04','#9333ea','#0284c7',
];

function clusterColor(cm, cn, clustersN) {
  return CLUSTER_COLORS[(cm * clustersN + cn) % CLUSTER_COLORS.length];
}

function hslForIdx(i, total) {
  return `hsl(${(i / total) * 300}, 65%, 42%)`;
}

// ── state ──
const S = {
  blocksM: 8,
  blocksN: 12,
  clusterM: 2,
  clusterN: 2,
  logSwizzle: 1,
  raster: 'AlongN',
  linearIdx: 0,
  colorMode: 'cluster',
  expandedLine: null, // which line's explanation is open
};

function derived() {
  const major = S.raster === 'AlongN' ? S.clusterN : S.clusterM;
  const minor = S.raster === 'AlongN' ? S.clusterM : S.clusterN;
  const blksMajor = S.raster === 'AlongN' ? S.blocksN : S.blocksM;
  const clusterBlkMajor = Math.floor(blksMajor / major);
  const total = S.blocksM * S.blocksN;
  const clustersM = Math.floor(S.blocksM / S.clusterM);
  const clustersN = Math.floor(S.blocksN / S.clusterN);
  return { major, minor, blksMajor, clusterBlkMajor, total, clustersM, clustersN };
}

function evalForIdx(idx) {
  const d = derived();
  const remainder = idx;
  const blkPerGridDim = Math.floor(remainder / d.minor);
  const ctaMinorHW = remainder % d.minor;
  const ctaM = S.raster === 'AlongN' ? ctaMinorHW : (remainder % d.major);
  const ctaN = S.raster === 'AlongN' ? (remainder % d.major) : ctaMinorHW;

  const result = getWorkIdxMAndN({
    blkPerGridDim,
    clusterShapeMajor: d.major,
    clusterShapeMinor: d.minor,
    clusterBlkMajor: d.clusterBlkMajor,
    logSwizzleSize: S.logSwizzle,
    rasterOrder: S.raster,
    ctaMInCluster: ctaM,
    ctaNInCluster: ctaN,
  });

  return { ...result.steps, blkPerGridDim, ctaMinorHW, ctaM, ctaN, remainder, d };
}

function buildTileMap() {
  const d = derived();
  const map = new Map();
  for (let i = 0; i < d.total; i++) {
    const e = evalForIdx(i);
    map.set(`${e.workIdxM},${e.workIdxN}`, i);
  }
  return map;
}

// ── explanation content for each explainable line ──
function explanations(e, d) {
  const swz = 1 << S.logSwizzle;
  return {
    180: {
      title: 'Collapse minor cluster dimension',
      body: `The caller divides the flat within-batch index (<code>remainder=${e.remainder}</code>) by the minor cluster shape (<code>${d.minor}</code>) to produce <code>blk_per_grid_dim</code>. This collapses each cluster's minor-axis CTAs into a single index. The remainder (<code>${e.ctaMinorHW}</code>) is the CTA's position within its cluster along the minor axis, which on real hardware comes from <code>block_id_in_cluster()</code>.`,
      math: `${e.remainder} / ${d.minor} = ${e.blkPerGridDim}`,
    },
    103: {
      title: 'Extract cluster ID and major offset',
      body: `Divides <code>blk_per_grid_dim=${e.blkPerGridDim}</code> by the major cluster shape (<code>${d.major}</code>). The quotient is the linearized <code>cluster_id</code> &mdash; a flat index over all clusters (in swizzled order). The remainder is which CTA within the cluster along the major axis.`,
      math: `${e.blkPerGridDim} / ${d.major} => cluster_id = ${e.clusterId}, major_offset = ${e.clusterMajorOffset}`,
    },
    106: {
      title: 'Minor offset from hardware',
      body: `With <code>RasterOrder::AlongN</code>, the major axis is N and the minor axis is M. So the minor intra-cluster offset comes from <code>cta_m_in_cluster</code> (the CTA's row within the cluster). On real hardware this is a register, not computed.`,
      math: `cluster_minor_offset = cta_m_in_cluster = ${e.clusterMinorOffset}`,
    },
    109: {
      title: 'Minor offset from hardware',
      body: `With <code>RasterOrder::AlongM</code>, the major axis is M and the minor axis is N. So the minor intra-cluster offset comes from <code>cta_n_in_cluster</code> (the CTA's column within the cluster).`,
      math: `cluster_minor_offset = cta_n_in_cluster = ${e.clusterMinorOffset}`,
    },
    116: {
      title: 'Swizzle decomposition: extract swizzle bits',
      body: `The swizzle works by interleaving <code>${swz}</code> adjacent minor-axis cluster rows so they share the same major-axis column range, improving L2 cache reuse. Here we extract the low <code>${S.logSwizzle}</code> bit(s) of <code>cluster_id</code> &mdash; this is the position within a swizzle group of ${swz}. The upper bits (<code>extra</code>) are the "de-swizzled" linear cluster index that will be turned into 2D coordinates next.`,
      math: `offset = ${e.clusterId} & ${swz - 1} = ${e.offset}    (which row within the swizzle group)`,
    },
    117: {
      title: 'Swizzle decomposition: de-swizzled index',
      body: `Shift out the swizzle bits to get the de-swizzled linear cluster index. This index counts clusters as if swizzle groups were single units.`,
      math: `extra = ${e.clusterId} >> ${S.logSwizzle} = ${e.extra}`,
    },
    119: {
      title: 'De-swizzled index to 2D cluster coordinates',
      body: `Divides <code>extra=${e.extra}</code> by <code>cluster_blk_major=${d.clusterBlkMajor}</code> (the number of clusters along the major axis). The quotient tells us which swizzle-group row along the minor axis; the remainder tells us which cluster column along the major axis.`,
      math: `${e.extra} / ${d.clusterBlkMajor} => minor_div_swz = ${e.clusterIdxMinorDivSwizzle}, major = ${e.clusterIdxMajor}`,
    },
    121: {
      title: 'Reconstruct true minor cluster index',
      body: `The swizzle-group index (<code>${e.clusterIdxMinorDivSwizzle}</code>) covers groups of <code>${swz}</code> minor rows. Multiply by the group size and add back the swizzle offset to get the actual cluster row along the minor axis. This is the inverse of the swizzle interleaving.`,
      math: `${e.clusterIdxMinorDivSwizzle} * ${swz} + ${e.offset} = ${e.clusterIdxMinor}`,
      border: 'yellow',
    },
    124: {
      title: 'Cluster coordinates to tile coordinates (minor)',
      body: `Each cluster spans <code>${d.minor}</code> tiles along the minor axis. Multiply the cluster index by the cluster size and add the intra-cluster offset to get the actual tile index.`,
      math: `${e.clusterIdxMinor} * ${d.minor} + ${e.clusterMinorOffset} = ${e.minorWorkIdx}`,
    },
    126: {
      title: 'Cluster coordinates to tile coordinates (major)',
      body: `Same logic for the major axis: cluster index times cluster size plus offset.`,
      math: `${e.clusterIdxMajor} * ${d.major} + ${e.clusterMajorOffset} = ${e.majorWorkIdx}`,
    },
    129: {
      title: 'Return tile coordinates (AlongN)',
      body: `With <code>AlongN</code>, minor=M and major=N. So <code>minor_work_idx</code> is the M tile index and <code>major_work_idx</code> is the N tile index.`,
      math: `return {M=${e.workIdxM}, N=${e.workIdxN}}`,
      border: 'green',
    },
    132: {
      title: 'Return tile coordinates (AlongM)',
      body: `With <code>AlongM</code>, major=M and minor=N. So <code>major_work_idx</code> is the M tile index and <code>minor_work_idx</code> is the N tile index.`,
      math: `return {M=${e.workIdxM}, N=${e.workIdxN}}`,
      border: 'green',
    },
  };
}

// ── render ──
function render() {
  const d = derived();
  const e = evalForIdx(S.linearIdx);
  const tileMap = buildTileMap();
  const swz = 1 << S.logSwizzle;
  const expl = explanations(e, d);

  const L = (num, code, evalText, cls, lineId) => {
    // lineId is used for the explanation toggle; if lineId is in expl, it's clickable
    const hasInfo = lineId && expl[lineId];
    const isExpanded = S.expandedLine === lineId;
    const activeClass = cls || '';
    const clickableClass = hasInfo ? ' clickable has-info' : '';

    let html = `<div class="code-line ${activeClass}${clickableClass}" ${hasInfo ? `data-line="${lineId}"` : ''}>`;
    html += `<div class="gutter">${num || ''}</div>`;
    html += `<div class="code-content">${code}</div>`;
    html += `<div class="eval-badge">${evalText || ''}</div>`;
    html += `</div>`;

    // explanation panel
    if (hasInfo) {
      const info = expl[lineId];
      const borderCls = info.border === 'green' ? ' border-green' : info.border === 'yellow' ? ' border-yellow' : '';
      html += `<div class="line-explain${isExpanded ? ' open' : ''}${borderCls}" data-explain="${lineId}">`;
      html += `<div class="ex-title">${info.title}</div>`;
      html += `<div>${info.body}</div>`;
      if (info.math) html += `<div style="margin-top:4px"><span class="ex-math">${info.math}</span></div>`;
      html += `</div>`;
    }

    return html;
  };

  document.getElementById('app').innerHTML = `
    <header>
      <h1>get_work_idx_m_and_n <span>// SM90 Tile Scheduler</span></h1>
      <div class="file-path">include/cutlass/gemm/kernel/sm90_tile_scheduler.hpp</div>
    </header>

    <div class="layout">
      <div class="code-panel">
        <div class="code-panel-header">
          <div class="tab"><div class="dot"></div>sm90_tile_scheduler.hpp</div>
          <div class="idx-ctrl">
            <label>linear_idx</label>
            <button class="nav-btn" id="btn-prev">&lt;</button>
            <input type="number" id="input-idx" value="${S.linearIdx}" min="0" max="${d.total - 1}">
            <button class="nav-btn" id="btn-next">&gt;</button>
            <label style="color:var(--text-muted)">/ ${d.total - 1}</label>
          </div>
        </div>
        <div class="code-body">
          <div class="code-section-label">Caller: static_tile_scheduler.hpp</div>
          ${L(176, `<span class="cm">// Map linear index into the CTA tiled problem shape</span>`, '', '')}
          ${L(178, `<span class="vr">remainder</span> = <span class="vr">linear_idx</span> % (<span class="vr">blocks_m</span> * <span class="vr">blocks_n</span>);`, `<span class="ev">= ${e.remainder}</span>`, 'active')}
          ${L(180, `<span class="kw">uint64_t</span> <span class="vr">blk_per_grid_dim</span> = divmod_cluster_shape_minor_.<span class="fn">divide</span>(<span class="vr">remainder</span>);`, `<span class="ev">= ${e.blkPerGridDim}</span>`, 'active', 180)}
          <div class="code-separator"></div>
          <div class="code-section-label">get_work_idx_m_and_n</div>
          ${L(92, `<span class="fn">get_work_idx_m_and_n</span>(`, '', '')}
          ${L(93, `    <span class="ty">uint64_t</span> <span class="pm">blk_per_grid_dim</span>,`, `<span class="ev">= ${e.blkPerGridDim}</span>`, '')}
          ${L(94, `    <span class="ty">FastDivmodU64Pow2</span> <span class="kw">const</span>& <span class="pm">divmod_cluster_shape_major</span>,`, `<span class="ev">.div=${d.major}</span>`, '')}
          ${L(95, `    <span class="ty">FastDivmodU64Pow2</span> <span class="kw">const</span>& <span class="pm">divmod_cluster_shape_minor</span>,`, `<span class="ev">.div=${d.minor}</span>`, '')}
          ${L(96, `    <span class="ty">FastDivmodU64</span> <span class="kw">const</span>& <span class="pm">divmod_cluster_blk_major</span>,`, `<span class="ev">.div=${d.clusterBlkMajor}</span>`, '')}
          ${L(97, `    <span class="ty">int32_t</span> <span class="pm">log_swizzle_size</span>,`, `<span class="ev">= ${S.logSwizzle}</span>`, '')}
          ${L(98, `    <span class="ty">RasterOrder</span> <span class="pm">raster_order</span>,`, `<span class="ev">= ${S.raster}</span>`, '')}
          ${L(99, `    <span class="ty">uint64_t</span> <span class="pm">cta_m_in_cluster</span>,`, `<span class="ev">= ${e.ctaM}</span>`, '')}
          ${L(100, `    <span class="ty">uint64_t</span> <span class="pm">cta_n_in_cluster</span>) {`, `<span class="ev">= ${e.ctaN}</span>`, '')}
          ${L('', '', '', '')}
          ${L(102, `  <span class="kw">uint64_t</span> <span class="vr">cluster_id</span>, <span class="vr">cluster_major_offset</span> = <span class="nu">0</span>, <span class="vr">cluster_minor_offset</span> = <span class="nu">0</span>;`, '', '')}
          ${L(103, `  <span class="fn">divmod_cluster_shape_major</span>(<span class="vr">cluster_id</span>, <span class="vr">cluster_major_offset</span>, <span class="vr">blk_per_grid_dim</span>);`, `<span class="ev">id=${e.clusterId} off=${e.clusterMajorOffset}</span>`, 'active', 103)}
          ${L('', '', '', '')}
          ${L(105, `  <span class="kw">if</span> (<span class="vr">raster_order</span> == <span class="ty">RasterOrder</span>::<span class="vr">AlongN</span>) {`, `<span class="ev">${S.raster === 'AlongN' ? 'true' : 'false'}</span>`, S.raster === 'AlongN' ? 'active' : '')}
          ${L(106, `    <span class="vr">cluster_minor_offset</span> = <span class="vr">cta_m_in_cluster</span>;`, S.raster === 'AlongN' ? `<span class="ev">= ${e.clusterMinorOffset}</span>` : '', S.raster === 'AlongN' ? 'active-green' : '', S.raster === 'AlongN' ? 106 : null)}
          ${L(107, `  }`, '', '')}
          ${L(108, `  <span class="kw">else</span> {`, '', '')}
          ${L(109, `    <span class="vr">cluster_minor_offset</span> = <span class="vr">cta_n_in_cluster</span>;`, S.raster !== 'AlongN' ? `<span class="ev">= ${e.clusterMinorOffset}</span>` : '', S.raster !== 'AlongN' ? 'active-green' : '', S.raster !== 'AlongN' ? 109 : null)}
          ${L(110, `  }`, '', '')}
          ${L('', '', '', '')}
          ${L(114, `  <span class="kw">uint64_t</span> <span class="vr">cluster_idx_minor_div_swizzle</span>, <span class="vr">extra</span>, <span class="vr">offset</span>;`, '', '')}
          ${L('', '', '', '')}
          ${L(116, `  <span class="vr">offset</span> = <span class="vr">cluster_id</span> & ((<span class="nu">1</span> << <span class="vr">log_swizzle_size</span>) - <span class="nu">1</span>);`, `<span class="ev">= ${e.offset}</span>`, 'active', 116)}
          ${L(117, `  <span class="vr">extra</span> = <span class="vr">cluster_id</span> >> <span class="vr">log_swizzle_size</span>;`, `<span class="ev">= ${e.extra}</span>`, 'active', 117)}
          ${L('', '', '', '')}
          ${L(119, `  <span class="fn">divmod_cluster_blk_major</span>(<span class="vr">cluster_idx_minor_div_swizzle</span>, <span class="vr">cluster_idx_major</span>, <span class="vr">extra</span>);`, `<span class="ev">q=${e.clusterIdxMinorDivSwizzle} r=${e.clusterIdxMajor}</span>`, 'active', 119)}
          ${L('', '', '', '')}
          ${L(121, `  <span class="vr">cluster_idx_minor</span> = <span class="vr">cluster_idx_minor_div_swizzle</span> * (<span class="nu">1</span> << <span class="vr">log_swizzle_size</span>) + <span class="vr">offset</span>;`, `<span class="ev">= ${e.clusterIdxMinor}</span>`, 'active-yellow', 121)}
          ${L('', '', '', '')}
          ${L(123, `  <span class="kw">auto</span> <span class="vr">minor_work_idx</span> = <span class="kw">static_cast</span>&lt;<span class="ty">int32_t</span>&gt;(`, '', '')}
          ${L(124, `      <span class="vr">cluster_idx_minor</span> * <span class="vr">divmod_cluster_shape_minor</span>.<span class="vr">divisor</span> + <span class="vr">cluster_minor_offset</span>);`, `<span class="ev">= ${e.minorWorkIdx}</span>`, 'active', 124)}
          ${L(125, `  <span class="kw">auto</span> <span class="vr">major_work_idx</span> = <span class="kw">static_cast</span>&lt;<span class="ty">int32_t</span>&gt;(`, '', '')}
          ${L(126, `      <span class="vr">cluster_idx_major</span> * <span class="vr">divmod_cluster_shape_major</span>.<span class="vr">divisor</span> + <span class="vr">cluster_major_offset</span>);`, `<span class="ev">= ${e.majorWorkIdx}</span>`, 'active', 126)}
          ${L('', '', '', '')}
          ${L(128, `  <span class="kw">if</span> (<span class="vr">raster_order</span> == <span class="ty">RasterOrder</span>::<span class="vr">AlongN</span>) {`, `<span class="ev">${S.raster === 'AlongN' ? 'true' : 'false'}</span>`, S.raster === 'AlongN' ? 'active' : '')}
          ${L(129, `    <span class="kw">return</span> {<span class="vr">minor_work_idx</span>, <span class="vr">major_work_idx</span>};`, S.raster === 'AlongN' ? `<span class="ev">{M=${e.workIdxM}, N=${e.workIdxN}}</span>` : '', S.raster === 'AlongN' ? 'active-green' : '', S.raster === 'AlongN' ? 129 : null)}
          ${L(130, `  }`, '', '')}
          ${L(131, `  <span class="kw">else</span> {`, '', '')}
          ${L(132, `    <span class="kw">return</span> {<span class="vr">major_work_idx</span>, <span class="vr">minor_work_idx</span>};`, S.raster !== 'AlongN' ? `<span class="ev">{M=${e.workIdxM}, N=${e.workIdxN}}</span>` : '', S.raster !== 'AlongN' ? 'active-green' : '', S.raster !== 'AlongN' ? 132 : null)}
          ${L(133, `  }`, '', '')}
          ${L(134, `}`, '', '')}
        </div>
      </div>

      <div class="right-panel">
        <div class="controls">
          <h2>Configuration</h2>
          <div class="ctrl-stack">
            <div class="ctrl-item">
              <label>blocks_m <span class="num">${S.blocksM}</span></label>
              <input type="range" id="c-bm" min="2" max="24" step="2" value="${S.blocksM}">
            </div>
            <div class="ctrl-item">
              <label>blocks_n <span class="num">${S.blocksN}</span></label>
              <input type="range" id="c-bn" min="2" max="24" step="2" value="${S.blocksN}">
            </div>
            <div class="ctrl-item">
              <label>cluster_m <span class="num">${S.clusterM}</span></label>
              <input type="range" id="c-cm" min="1" max="4" step="1" value="${S.clusterM}">
            </div>
            <div class="ctrl-item">
              <label>cluster_n <span class="num">${S.clusterN}</span></label>
              <input type="range" id="c-cn" min="1" max="4" step="1" value="${S.clusterN}">
            </div>
            <div class="ctrl-item">
              <label>log_swizzle <span class="num">${S.logSwizzle}</span></label>
              <input type="range" id="c-sw" min="0" max="3" step="1" value="${S.logSwizzle}">
            </div>
            <div class="ctrl-item">
              <label>raster_order</label>
              <select id="c-ro">
                <option value="AlongN" ${S.raster === 'AlongN' ? 'selected' : ''}>AlongN</option>
                <option value="AlongM" ${S.raster === 'AlongM' ? 'selected' : ''}>AlongM</option>
              </select>
            </div>
          </div>
          <hr class="separator">
          <div class="info-summary">
            <div><span class="hl">total:</span> ${d.total} tiles &middot; <span class="hl">clusters:</span> ${d.clustersM}&times;${d.clustersN}</div>
            <div><span class="hl">major:</span> ${S.raster === 'AlongN' ? 'N' : 'M'}(${d.major}) &middot; <span class="hl">minor:</span> ${S.raster === 'AlongN' ? 'M' : 'N'}(${d.minor}) &middot; <span class="hl">blk_maj:</span> ${d.clusterBlkMajor}</div>
            <div><span class="hl">swizzle:</span> group of ${swz}</div>
            <div style="margin-top:4px;border-top:1px solid var(--border);padding-top:4px;">
              <span class="gl">idx ${S.linearIdx}</span> &rarr; <span class="gl">(M=${e.workIdxM}, N=${e.workIdxN})</span>
            </div>
          </div>
        </div>

        <div class="grid-section">
          <button class="color-toggle" id="btn-color">${S.colorMode}</button>
          <h2>Tile Grid</h2>
          <div class="grid-axes">
            <div class="axis-n">N &rarr;</div>
            <div class="axis-m">M</div>
            ${renderGrid(tileMap, d)}
          </div>
        </div>
      </div>
    </div>
    <div class="tooltip" id="tooltip"></div>
  `;

  bindEvents(d, tileMap);
}

function renderGrid(tileMap, d) {
  const cellSize = Math.max(16, Math.min(26, Math.floor(270 / Math.max(S.blocksM, S.blocksN))));
  let html = `<div class="tile-grid" style="grid-template-columns:repeat(${S.blocksN},${cellSize}px);grid-auto-rows:${cellSize}px;">`;
  for (let m = 0; m < S.blocksM; m++) {
    for (let n = 0; n < S.blocksN; n++) {
      const idx = tileMap.get(`${m},${n}`);
      const isSelected = idx === S.linearIdx;
      const cm = Math.floor(m / S.clusterM);
      const cn = Math.floor(n / S.clusterN);
      const bt = m % S.clusterM === 0 ? ' cluster-top' : '';
      const bl = n % S.clusterN === 0 ? ' cluster-left' : '';
      const sel = isSelected ? ' selected' : '';
      const bg = S.colorMode === 'cluster'
        ? clusterColor(cm, cn, d.clustersN)
        : (idx !== undefined ? hslForIdx(idx, d.total) : '#222');
      const label = idx !== undefined && cellSize >= 20 ? idx : '';
      html += `<div class="tile${bt}${bl}${sel}" style="background:${bg}" data-idx="${idx}" data-m="${m}" data-n="${n}">${label}</div>`;
    }
  }
  html += '</div>';
  return html;
}

function bindEvents(d, tileMap) {
  // Index controls
  document.getElementById('input-idx').addEventListener('change', ev => {
    const v = parseInt(ev.target.value);
    if (!isNaN(v) && v >= 0 && v < d.total) { S.linearIdx = v; S.expandedLine = null; render(); }
  });
  document.getElementById('btn-prev').addEventListener('click', () => {
    if (S.linearIdx > 0) { S.linearIdx--; S.expandedLine = null; render(); }
  });
  document.getElementById('btn-next').addEventListener('click', () => {
    if (S.linearIdx < d.total - 1) { S.linearIdx++; S.expandedLine = null; render(); }
  });

  // Arrow keys
  const handleKey = ev => {
    if (ev.target.tagName === 'INPUT') return;
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (S.linearIdx > 0) { S.linearIdx--; S.expandedLine = null; render(); }
    }
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (S.linearIdx < d.total - 1) { S.linearIdx++; S.expandedLine = null; render(); }
    }
  };
  document.removeEventListener('keydown', handleKey);
  document.addEventListener('keydown', handleKey);

  // Config sliders
  const bind = (id, key) => {
    document.getElementById(id)?.addEventListener('input', ev => {
      S[key] = parseInt(ev.target.value);
      validate();
      S.expandedLine = null;
      render();
    });
  };
  bind('c-bm', 'blocksM');
  bind('c-bn', 'blocksN');
  bind('c-cm', 'clusterM');
  bind('c-cn', 'clusterN');
  bind('c-sw', 'logSwizzle');
  document.getElementById('c-ro').addEventListener('change', ev => {
    S.raster = ev.target.value;
    validate();
    S.expandedLine = null;
    render();
  });

  // Color toggle
  document.getElementById('btn-color').addEventListener('click', () => {
    S.colorMode = S.colorMode === 'cluster' ? 'linear' : 'cluster';
    render();
  });

  // Clickable code lines -> toggle explanation
  document.querySelectorAll('.code-line.clickable[data-line]').forEach(el => {
    el.addEventListener('click', () => {
      const lineId = parseInt(el.dataset.line);
      S.expandedLine = S.expandedLine === lineId ? null : lineId;
      // Toggle without full re-render for smooth animation
      document.querySelectorAll('.line-explain').forEach(ex => {
        const exId = parseInt(ex.dataset.explain);
        if (exId === S.expandedLine) {
          ex.classList.add('open');
        } else {
          ex.classList.remove('open');
        }
      });
    });
  });

  // Tile clicks
  document.querySelectorAll('.tile[data-idx]').forEach(el => {
    el.addEventListener('click', () => {
      const idx = parseInt(el.dataset.idx);
      if (!isNaN(idx)) { S.linearIdx = idx; S.expandedLine = null; render(); }
    });
  });

  // Tile tooltips
  const tooltip = document.getElementById('tooltip');
  document.querySelectorAll('.tile[data-idx]').forEach(el => {
    el.addEventListener('mouseenter', () => {
      const idx = parseInt(el.dataset.idx);
      if (isNaN(idx)) return;
      const ev2 = evalForIdx(idx);
      tooltip.innerHTML = `
        <div><span class="tt-label">linear_idx:</span> <span class="tt-val">${idx}</span></div>
        <div><span class="tt-label">tile (M,N):</span> <span class="tt-val">(${ev2.workIdxM}, ${ev2.workIdxN})</span></div>
        <div><span class="tt-label">cluster_id:</span> <span class="tt-val">${ev2.clusterId}</span></div>
        <div><span class="tt-label">cluster (min,maj):</span> <span class="tt-val">(${ev2.clusterIdxMinor}, ${ev2.clusterIdxMajor})</span></div>
      `;
      tooltip.classList.add('visible');
    });
    el.addEventListener('mousemove', ev => {
      tooltip.style.left = (ev.clientX + 14) + 'px';
      tooltip.style.top = (ev.clientY + 14) + 'px';
    });
    el.addEventListener('mouseleave', () => tooltip.classList.remove('visible'));
  });
}

function validate() {
  const sw = 1 << S.logSwizzle;
  S.blocksM = Math.max(S.clusterM * sw, Math.floor(S.blocksM / (S.clusterM * sw)) * S.clusterM * sw);
  S.blocksN = Math.max(S.clusterN * sw, Math.floor(S.blocksN / (S.clusterN * sw)) * S.clusterN * sw);
  const total = S.blocksM * S.blocksN;
  if (S.linearIdx >= total) S.linearIdx = total - 1;
}

render();

// Faithful JS port of CUTLASS sm90_tile_scheduler.hpp :: get_work_idx_m_and_n
// All intermediate values are captured for visualization.

export function getWorkIdxMAndN({
  blkPerGridDim,
  clusterShapeMajor,
  clusterShapeMinor,
  clusterBlkMajor, // = problem_blocks_major / cluster_shape_major
  logSwizzleSize,
  rasterOrder, // 'AlongN' or 'AlongM'
  ctaMInCluster,
  ctaNInCluster,
}) {
  const steps = {};

  // Step 1: divmod_cluster_shape_major(cluster_id, cluster_major_offset, blk_per_grid_dim)
  const clusterId = Math.floor(blkPerGridDim / clusterShapeMajor);
  const clusterMajorOffset = blkPerGridDim % clusterShapeMajor;
  steps.clusterId = clusterId;
  steps.clusterMajorOffset = clusterMajorOffset;

  // Step 2: cluster_minor_offset from hardware block_id_in_cluster
  let clusterMinorOffset;
  if (rasterOrder === 'AlongN') {
    clusterMinorOffset = ctaMInCluster;
  } else {
    clusterMinorOffset = ctaNInCluster;
  }
  steps.clusterMinorOffset = clusterMinorOffset;

  // Step 3: Swizzle decomposition
  const swizzleSize = 1 << logSwizzleSize;
  const offset = clusterId & (swizzleSize - 1);
  const extra = clusterId >> logSwizzleSize;
  steps.swizzleSize = swizzleSize;
  steps.offset = offset;
  steps.extra = extra;

  // Step 4: divmod_cluster_blk_major(cluster_idx_minor_div_swizzle, cluster_idx_major, extra)
  const clusterIdxMajor = extra % clusterBlkMajor;
  const clusterIdxMinorDivSwizzle = Math.floor(extra / clusterBlkMajor);
  steps.clusterIdxMajor = clusterIdxMajor;
  steps.clusterIdxMinorDivSwizzle = clusterIdxMinorDivSwizzle;

  // Step 5: Reconstruct true minor index
  const clusterIdxMinor = clusterIdxMinorDivSwizzle * swizzleSize + offset;
  steps.clusterIdxMinor = clusterIdxMinor;

  // Step 6: Convert cluster coords to tile coords
  const minorWorkIdx = clusterIdxMinor * clusterShapeMinor + clusterMinorOffset;
  const majorWorkIdx = clusterIdxMajor * clusterShapeMajor + clusterMajorOffset;
  steps.minorWorkIdx = minorWorkIdx;
  steps.majorWorkIdx = majorWorkIdx;

  // Step 7: Map to M, N
  let workIdxM, workIdxN;
  if (rasterOrder === 'AlongN') {
    workIdxM = minorWorkIdx;
    workIdxN = majorWorkIdx;
  } else {
    workIdxM = majorWorkIdx;
    workIdxN = minorWorkIdx;
  }
  steps.workIdxM = workIdxM;
  steps.workIdxN = workIdxN;

  return { workIdxM, workIdxN, steps };
}

// Compute the full tile mapping for every linear index
export function computeFullMapping({
  problemBlocksM,
  problemBlocksN,
  clusterShapeM,
  clusterShapeN,
  logSwizzleSize,
  rasterOrder,
}) {
  const clusterShapeMajor = rasterOrder === 'AlongN' ? clusterShapeN : clusterShapeM;
  const clusterShapeMinor = rasterOrder === 'AlongN' ? clusterShapeM : clusterShapeN;
  const problemBlocksMajor = rasterOrder === 'AlongN' ? problemBlocksN : problemBlocksM;
  const clusterBlkMajor = Math.floor(problemBlocksMajor / clusterShapeMajor);

  const totalBlocks = problemBlocksM * problemBlocksN;
  const tiles = [];

  for (let linearIdx = 0; linearIdx < totalBlocks; linearIdx++) {
    // Caller logic from static_tile_scheduler.hpp
    const remainder = linearIdx; // single batch
    const blkPerGridDim = Math.floor(remainder / clusterShapeMinor);
    const ctaMinorOffset = remainder % clusterShapeMinor;

    // The minor offset comes from the hardware; for visualization we derive it
    const ctaMInCluster = rasterOrder === 'AlongN' ? ctaMinorOffset : (remainder % clusterShapeMajor);
    const ctaNInCluster = rasterOrder === 'AlongN' ? (remainder % clusterShapeMajor) : ctaMinorOffset;

    // But actually, within a cluster the major offset comes from divmod,
    // and the minor offset from hardware. Let's be precise:
    // blk_per_grid_dim = remainder / cluster_shape_minor
    // Then inside get_work_idx_m_and_n:
    //   cluster_id = blk_per_grid_dim / cluster_shape_major
    //   cluster_major_offset = blk_per_grid_dim % cluster_shape_major
    //   cluster_minor_offset = cta_{m or n}_in_cluster (from hardware)
    // The hardware assigns cta_in_cluster based on position within the cluster launch.
    // For our linearized simulation, the minor offset is remainder % cluster_shape_minor.

    const result = getWorkIdxMAndN({
      blkPerGridDim,
      clusterShapeMajor,
      clusterShapeMinor,
      clusterBlkMajor,
      logSwizzleSize,
      rasterOrder,
      ctaMInCluster,
      ctaNInCluster,
    });

    tiles.push({
      linearIdx,
      blkPerGridDim,
      ...result,
      ...result.steps,
      ctaMInCluster,
      ctaNInCluster,
    });
  }

  return tiles;
}

// Compute cluster ID for each tile (for coloring clusters)
export function computeClusterMap({
  problemBlocksM,
  problemBlocksN,
  clusterShapeM,
  clusterShapeN,
}) {
  const clustersM = Math.floor(problemBlocksM / clusterShapeM);
  const clustersN = Math.floor(problemBlocksN / clusterShapeN);
  const map = [];
  for (let m = 0; m < problemBlocksM; m++) {
    for (let n = 0; n < problemBlocksN; n++) {
      const cm = Math.floor(m / clusterShapeM);
      const cn = Math.floor(n / clusterShapeN);
      const clusterLinear = cm * clustersN + cn;
      map.push({ m, n, clusterM: cm, clusterN: cn, clusterLinear });
    }
  }
  return { map, clustersM, clustersN };
}

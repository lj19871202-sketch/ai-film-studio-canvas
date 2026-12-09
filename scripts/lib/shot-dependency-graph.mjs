const clean = (value) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const values = (value) => (Array.isArray(value) ? value : [value]).map(clean).filter(Boolean);

/** Build an explainable shot dependency graph from storyboard order and shared continuity anchors. */
export function buildShotDependencyGraph(shots = []) {
  const nodes = shots.map((shot, index) => ({
    shot_id: String(shot?.shot_id || `S${String(index + 1).padStart(3, "0")}`),
    sequence_index: index,
    characters: values(shot?.characters ?? shot?.character),
    scenes: values(shot?.scene ?? shot?.location),
    props: values(shot?.props ?? shot?.key_props),
  }));
  const edges = [];
  const add = (from, to, type, anchor = null) => {
    if (from === to || edges.some((edge) => edge.from === from && edge.to === to && edge.type === type)) return;
    edges.push({ from, to, type, anchor });
  };
  for (let i = 0; i < nodes.length; i += 1) {
    if (i > 0) add(nodes[i - 1].shot_id, nodes[i].shot_id, "sequence_continuity");
    for (let j = i + 1; j < nodes.length; j += 1) {
      for (const field of ["characters", "scenes", "props"]) {
        const shared = nodes[i][field].filter((value) => nodes[j][field].includes(value));
        for (const anchor of shared) {
          add(nodes[i].shot_id, nodes[j].shot_id, `${field}_continuity`, anchor);
          add(nodes[j].shot_id, nodes[i].shot_id, `${field}_continuity`, anchor);
        }
      }
    }
  }
  return { schema_version: 1, generated_at: new Date().toISOString(), nodes: nodes.map(({ characters, scenes, props, ...node }) => node), edges };
}

/** Return the directly or transitively affected shots; default depth 1 avoids broad cascade repair. */
export function affectedShotsFor(graph, shotId, { maxDepth = 1 } = {}) {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw new Error("镜头依赖图无效");
  if (!graph.nodes.some((node) => node.shot_id === shotId)) return [];
  const seen = new Set([shotId]);
  let frontier = [shotId];
  for (let depth = 0; depth < maxDepth; depth += 1) {
    const next = [];
    for (const current of frontier) {
      for (const edge of graph.edges) {
        if (edge.from === current && !seen.has(edge.to)) { seen.add(edge.to); next.push(edge.to); }
      }
    }
    frontier = next;
  }
  return [...seen].filter((id) => id !== shotId);
}

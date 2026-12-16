const clean = (value) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const values = (value) => (Array.isArray(value) ? value : [value]).map(clean).filter(Boolean);

/** Build an explainable shot dependency graph from storyboard order and shared continuity anchors. */
export function buildShotDependencyGraph(shots = [], tasks = []) {
  const nodes = shots.map((shot, index) => ({
    shot_id: String(shot?.shot_id || `S${String(index + 1).padStart(3, "0")}`),
    sequence_index: index,
    characters: values(shot?.characters ?? shot?.character),
    scenes: values(shot?.scene_id ?? shot?.scene ?? shot?.location),
    props: values(shot?.props ?? shot?.key_props),
  }));
  const edges = [];
  const seen = new Set();
  const add = (from, to, type, anchor = null) => {
    const key = JSON.stringify([from, to, type]);
    if (from === to || seen.has(key)) return;
    seen.add(key);
    edges.push({ from, to, type, anchor });
  };
  const last = new Map();
  for (const [i, node] of nodes.entries()) {
    if (i > 0 && Number(shots[i - 1].episode_id ?? 1) === Number(shots[i].episode_id ?? 1)) {
      add(nodes[i - 1].shot_id, node.shot_id, "sequence_continuity");
      add(node.shot_id, nodes[i - 1].shot_id, "sequence_continuity");
    }
    for (const field of ["characters", "scenes", "props"]) {
      for (const anchor of node[field]) {
        const key = `${field}:${anchor}`;
        if (last.has(key)) add(last.get(key), node.shot_id, `${field}_continuity`, anchor);
        last.set(key, node.shot_id);
      }
    }
  }
  for (const task of tasks) {
    for (const key of ["tail_frame_from", "reference_video_from"]) if (task[key]) add(task[key], task.shot_id, key);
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
        if (edge.from === current && ["sequence_continuity", "tail_frame_from", "reference_video_from"].includes(edge.type) && !seen.has(edge.to)) { seen.add(edge.to); next.push(edge.to); }
      }
    }
    frontier = next;
  }
  return [...seen].filter((id) => id !== shotId);
}

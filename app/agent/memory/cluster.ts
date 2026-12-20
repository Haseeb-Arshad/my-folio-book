/* ───────────────────────────────────────────────────────────
   Average-linkage clustering over cosine similarity.

   SkillRefiner clusters trace summaries with UMAP + HDBSCAN and
   treats singletons as noise. A portfolio produces tens to a few
   hundred traces per run, small enough for exact agglomerative
   clustering: merge the two most similar groups while their
   average similarity clears a threshold. Same contract: groups
   of one are dropped by the caller, so a refinement always
   reflects a recurring pattern rather than one odd conversation.
   ─────────────────────────────────────────────────────────── */

export function cosine(left: readonly number[], right: readonly number[]) {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  if (!leftNorm || !rightNorm) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

/* Returns clusters as lists of input indexes, largest first. */
export function clusterByCosine(vectors: readonly (readonly number[])[], threshold: number) {
  const count = vectors.length;
  if (count === 0) return [] as number[][];

  const members: (number[] | null)[] = vectors.map((_, index) => [index]);
  // sums[i][j]: total pairwise similarity between the members of i and j.
  const sums: number[][] = vectors.map(() => new Array<number>(count).fill(0));
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 1; j < count; j += 1) {
      const similarity = cosine(vectors[i], vectors[j]);
      sums[i][j] = similarity;
      sums[j][i] = similarity;
    }
  }

  while (true) {
    let best = -Infinity;
    let pair: [number, number] | null = null;
    for (let i = 0; i < count; i += 1) {
      const left = members[i];
      if (!left) continue;
      for (let j = i + 1; j < count; j += 1) {
        const right = members[j];
        if (!right) continue;
        const average = sums[i][j] / (left.length * right.length);
        if (average > best) {
          best = average;
          pair = [i, j];
        }
      }
    }
    if (!pair || best < threshold) break;

    const [keep, drop] = pair;
    members[keep] = [...members[keep]!, ...members[drop]!];
    members[drop] = null;
    for (let k = 0; k < count; k += 1) {
      if (k === keep || !members[k]) continue;
      sums[keep][k] += sums[drop][k];
      sums[k][keep] = sums[keep][k];
    }
  }

  return members
    .filter((group): group is number[] => Boolean(group))
    .sort((left, right) => right.length - left.length || left[0] - right[0]);
}

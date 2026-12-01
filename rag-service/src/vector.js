export function dot(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i]
  return sum
}

export function unit(vector) {
  const norm = Math.sqrt(dot(vector, vector))
  return norm ? vector.map(v => v / norm) : vector
}

export function meanVector(vectors, dim) {
  const mean = new Array(dim).fill(0)
  for (const vector of vectors) {
    for (let i = 0; i < dim; i++) mean[i] += vector[i] / vectors.length
  }
  return mean
}

/** 线性插值分位数，传入的数组必须已升序排好 */
export function quantile(sorted, p) {
  const index = (sorted.length - 1) * p
  const lo = Math.floor(index)
  const hi = Math.ceil(index)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo)
}

// 剥离质心方向（embedding 各向异性校正）：减掉在质心上的投影，让语义差异重新拉开
export function stripCentroid(vector, centroid) {
  const k = dot(vector, centroid)
  return unit(vector.map((v, i) => v - k * centroid[i]))
}

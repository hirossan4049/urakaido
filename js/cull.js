// instanced street furniture over a whole district: only what stands within reach of the view is sent to the GPU
const L = [];
export const cull = {
  // mesh: a filled InstancedMesh, R: radius in metres, group: neighbours in the list that belong together (their first one decides)
  add(mesh, R, group = 1) { L.push({mesh, R, group, all: mesh.instanceMatrix.array.slice(0, mesh.count * 16), n: mesh.count, x: 1e9, z: 0}); },
  update(x, z) { for (const c of L) { if (Math.abs(c.x - x) + Math.abs(c.z - z) < 24) continue; c.x = x; c.z = z; const {all, group} = c, out = c.mesh.instanceMatrix.array, r2 = c.R * c.R; let m = 0; for (let i = 0; i < c.n; i += group) { const o = i * 16, dx = all[o + 12] - x, dz = all[o + 14] - z; if (dx * dx + dz * dz > r2) continue; const e = Math.min(group, c.n - i) * 16; for (let k = 0; k < e; k++) out[m * 16 + k] = all[o + k]; m += e / 16; } c.mesh.count = m; c.mesh.visible = m > 0; c.mesh.instanceMatrix.needsUpdate = true; } },
};

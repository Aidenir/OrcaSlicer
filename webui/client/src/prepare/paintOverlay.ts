import * as T from 'three';

export type PaintPatch = { color: string; vertices?: number[]; sphere?: number[] };

// Before Apply, clip each touched face against the brush sphere in the fragment
// shader. After Apply the server provides the actual TriangleSelector leaves.
export function paintOverlay(scene: T.Group, g: T.BufferGeometry, world: T.Matrix4) {
  const material = new T.ShaderMaterial({
    side: T.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    vertexShader: `
    attribute vec4 brush;
    attribute vec3 tint;
    varying vec4 sphere;
    varying vec3 pigment;
    varying vec3 point;
    void main(){
      point=position;
      sphere=brush;
      pigment=tint;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
    }
  `,
    fragmentShader: `
    varying vec4 sphere;
    varying vec3 pigment;
    varying vec3 point;
    void main(){
      if(sphere.w>0.0 && distance(point,sphere.xyz)>sphere.w) discard;
      gl_FragColor=vec4(pigment,1.0);
      #include <colorspace_fragment>
    }
  `,
  });
  const mesh = new T.Mesh(new T.BufferGeometry(), material);
  mesh.renderOrder = 1;
  scene.add(mesh);
  const vertex = new T.Vector3(),
    color = new T.Color();
  function draw(patches: Map<number, PaintPatch[]>) {
    mesh.visible = patches.size > 0;
    if (!mesh.visible) return;
    const positions: number[] = [],
      brush: number[] = [],
      tint: number[] = [];
    for (const [face, parts] of patches)
      for (const patch of parts) {
        color.set(patch.color);
        for (let i = 0; i < 3; i++) {
          if (patch.vertices) vertex.fromArray(patch.vertices, 3 * i).applyMatrix4(world);
          else vertex.fromBufferAttribute(g.getAttribute('position'), face * 3 + i);
          positions.push(vertex.x, vertex.y, vertex.z);
          tint.push(color.r, color.g, color.b);
          brush.push(...(patch.sphere ?? [0, 0, 0, 0]));
        }
      }
    mesh.geometry.dispose();
    mesh.geometry = new T.BufferGeometry();
    mesh.geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    mesh.geometry.setAttribute('brush', new T.Float32BufferAttribute(brush, 4));
    mesh.geometry.setAttribute('tint', new T.Float32BufferAttribute(tint, 3));
  }
  return {
    draw,
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}

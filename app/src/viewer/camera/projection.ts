import * as THREE from "three";

/*
 * Where the renderer has reversed depth (EXT_clip_control), three makes the camera's
 * projection reversed too, once it has drawn with it: depth goes from 1 at the near
 * plane to 0 at the far one, and a point behind the camera has a z below 0. Before,
 * from -1 to 1, and above 1 behind it. Whatever reads that projection asks here.
 */

/** What the camera sees, in the coordinates of `object`, into `frustum`. */
export function frustumOf(
  camera: THREE.Camera,
  object: THREE.Object3D,
  frustum: THREE.Frustum,
  matrix = new THREE.Matrix4(),
): THREE.Frustum {
  matrix
    .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    .multiply(object.matrixWorld);
  return frustum.setFromProjectionMatrix(
    matrix,
    THREE.WebGLCoordinateSystem,
    camera.reversedDepth,
  );
}

/** A projected z between the near and the far plane. */
export function withinDepth(z: number, camera: THREE.Camera): boolean {
  return camera.reversedDepth ? z >= 0 && z <= 1 : z >= -1 && z <= 1;
}

/** A projected z past the far plane, or behind the camera. */
export function pastFar(z: number, camera: THREE.Camera): boolean {
  return camera.reversedDepth ? z < 0 : z > 1;
}

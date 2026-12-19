// Rotating the lineup by hand (Classic and Match Tracking; Stat Book doesn't use rotations).
//
// Court slots 0..5 hold positions 4,3,2,5,6,1 (front row first, net at the top).
// Forward is the normal side-out rotation (clockwise): 1 -> 6 -> 5 -> 4 -> 3 -> 2 -> 1.

export const rotateCourtForward = (c) => [c[3], c[0], c[1], c[4], c[5], c[2]];
export const rotateCourtBack = (c) => [c[1], c[2], c[5], c[0], c[3], c[4]];

// Where a back-row player crosses into the front row, which a libero may never do.
// from: slot before rotating, to: slot after, opposite: slot of the player across from them.
export const FRONT_ROW_CROSSING = {
  forward: { from: 3, to: 0, opposite: 2 }, // position 5 -> 4
  back: { from: 5, to: 2, opposite: 0 }, // position 1 -> 2
};

// "I want to play the game as is"
export const widescreen = false;
export let useCRT = false;

// "I know what I'm doing"
export const BASE_HEIGHT = 224;
export const BASE_WIDTH = widescreen ? 398 : 256;
export const FRAME_RATE = 60;
export const WALK_SPEED     = 1.5;
export const DIAGONAL_SPEED = 1;
export const cardinalPattern = [1, 1, 2, 1, 1, 2, 1, 2];
export const diagonalPattern = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0];
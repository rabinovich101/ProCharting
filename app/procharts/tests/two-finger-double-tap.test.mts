import assert from 'node:assert/strict';
import test from 'node:test';

import {
  TWO_FINGER_DOUBLE_TAP_MAX_GAP_MS,
  TWO_FINGER_TAP_MAX_CONTACT_MS,
  TWO_FINGER_TAP_MAX_TRAVEL_PX,
  createTwoFingerDoubleTapState,
  trackTwoFingerTapCancel,
  trackTwoFingerTapEnd,
  trackTwoFingerTapMove,
  trackTwoFingerTapStart,
  type TwoFingerDoubleTapState,
  type TwoFingerTapTouch,
} from '../features/chart/lib/two-finger-double-tap.ts';

const finger = (identifier: number, clientX = 100 + identifier * 80, clientY = 200) => ({
  identifier,
  clientX,
  clientY,
});

type GestureStep =
  | {
      type: 'start';
      at: number;
      touches: TwoFingerTapTouch[];
      startedOnChart?: boolean;
      noOtherFingerDown?: boolean;
    }
  | { type: 'move'; touches: TwoFingerTapTouch[] }
  | { type: 'end'; at: number; touches: TwoFingerTapTouch[] }
  | { type: 'cancel'; touches: TwoFingerTapTouch[] };

/** Plays the steps in order and returns the index of every step that recognized a double tap. */
const play = (
  steps: GestureStep[],
  initial: TwoFingerDoubleTapState = createTwoFingerDoubleTapState(),
) => {
  let state = initial;
  const firedAt: number[] = [];
  steps.forEach((step, index) => {
    if (step.type === 'start') {
      state = trackTwoFingerTapStart(
        state,
        step.touches,
        step.at,
        step.startedOnChart,
        step.noOtherFingerDown,
      );
    } else if (step.type === 'move') {
      state = trackTwoFingerTapMove(state, step.touches);
    } else if (step.type === 'end') {
      const result = trackTwoFingerTapEnd(state, step.touches, step.at);
      state = result.state;
      if (result.isDoubleTap) firedAt.push(index);
    } else {
      state = trackTwoFingerTapCancel(state, step.touches);
    }
  });
  return { firedAt, state };
};

/** Both fingers in one event each way, the way a device may report them. */
const simultaneousTap = (downAt: number, upAt: number, firstId = 0): GestureStep[] => [
  { type: 'start', at: downAt, touches: [finger(firstId), finger(firstId + 1)] },
  { type: 'end', at: upAt, touches: [finger(firstId), finger(firstId + 1)] },
];

/** One finger per event each way, the way Chrome DevTools Protocol touches arrive. */
const staggeredTap = (downAt: number, upAt: number, firstId = 0): GestureStep[] => [
  { type: 'start', at: downAt, touches: [finger(firstId)] },
  { type: 'start', at: downAt + 5, touches: [finger(firstId + 1)] },
  { type: 'end', at: upAt - 5, touches: [finger(firstId)] },
  { type: 'end', at: upAt, touches: [finger(firstId + 1)] },
];

test('one two-finger tap does not fire', () => {
  assert.deepEqual(play(simultaneousTap(0, 80)).firedAt, []);
  assert.deepEqual(play(staggeredTap(0, 80)).firedAt, []);
});

test('a two-finger double tap fires once, on the last lift of the second tap', () => {
  assert.deepEqual(play([...simultaneousTap(0, 80), ...simultaneousTap(200, 280, 2)]).firedAt, [3]);
  assert.deepEqual(play([...staggeredTap(0, 80), ...staggeredTap(200, 280, 2)]).firedAt, [7]);
  assert.deepEqual(
    play([...staggeredTap(0, 80), ...simultaneousTap(200, 280, 2)]).firedAt,
    [5],
    'a staggered tap pairs with a simultaneous one',
  );
});

test('a third tap starts a new pair instead of firing again', () => {
  const taps = [
    ...simultaneousTap(0, 80),
    ...simultaneousTap(200, 280, 2),
    ...simultaneousTap(400, 480, 4),
  ];
  assert.deepEqual(play(taps).firedAt, [3]);
  assert.deepEqual(play([...taps, ...simultaneousTap(600, 680, 6)]).firedAt, [3, 7]);
});

test('a slow second tap does not fire, and becomes the first tap of a new pair', () => {
  const gap = TWO_FINGER_DOUBLE_TAP_MAX_GAP_MS;
  assert.deepEqual(
    play([...simultaneousTap(0, 80), ...simultaneousTap(80 + gap, 160 + gap)]).firedAt,
    [3],
  );
  assert.deepEqual(
    play([...simultaneousTap(0, 80), ...simultaneousTap(81 + gap, 161 + gap)]).firedAt,
    [],
  );
  assert.deepEqual(
    play([
      ...simultaneousTap(0, 80),
      ...simultaneousTap(81 + gap, 161 + gap),
      ...simultaneousTap(261 + gap, 341 + gap),
    ]).firedAt,
    [5],
  );
});

test(`a finger that travels more than ${TWO_FINGER_TAP_MAX_TRAVEL_PX}px is not a tap`, () => {
  const limit = TWO_FINGER_TAP_MAX_TRAVEL_PX;
  const movedSecondTap = (travel: number): GestureStep[] => [
    { type: 'start', at: 200, touches: [finger(2), finger(3)] },
    { type: 'move', touches: [finger(2, 260 + travel, 200)] },
    { type: 'end', at: 280, touches: [finger(2), finger(3)] },
  ];
  assert.deepEqual(play([...simultaneousTap(0, 80), ...movedSecondTap(limit)]).firedAt, [4]);
  assert.deepEqual(play([...simultaneousTap(0, 80), ...movedSecondTap(limit + 1)]).firedAt, []);

  // Travel is the farthest the finger got, not where it lifted.
  assert.deepEqual(
    play([
      ...simultaneousTap(0, 80),
      { type: 'start', at: 200, touches: [finger(2), finger(3)] },
      { type: 'move', touches: [finger(2, 260, 200 + limit + 6)] },
      { type: 'move', touches: [finger(2)] },
      { type: 'end', at: 280, touches: [finger(2), finger(3)] },
    ]).firedAt,
    [],
  );

  // A move the end event reports without a touchmove before it still counts.
  assert.deepEqual(
    play([
      ...simultaneousTap(0, 80),
      { type: 'start', at: 200, touches: [finger(2), finger(3)] },
      { type: 'end', at: 280, touches: [finger(2), finger(3, 340, 200 + limit + 1)] },
    ]).firedAt,
    [],
  );
});

test(`a contact longer than ${TWO_FINGER_TAP_MAX_CONTACT_MS}ms is not a tap`, () => {
  const limit = TWO_FINGER_TAP_MAX_CONTACT_MS;
  assert.deepEqual(
    play([...staggeredTap(0, limit), ...simultaneousTap(limit + 100, 2 * limit + 100, 2)]).firedAt,
    [5],
  );
  assert.deepEqual(
    play([...staggeredTap(0, limit + 1), ...simultaneousTap(limit + 100, limit + 180, 2)]).firedAt,
    [],
  );
  assert.deepEqual(
    play([...simultaneousTap(0, 80), ...simultaneousTap(200, 201 + limit, 2)]).firedAt,
    [],
  );
});

test('three fingers are not a two-finger tap', () => {
  const threeFingerTap = (downAt: number, firstId: number): GestureStep[] => [
    { type: 'start', at: downAt, touches: [finger(firstId), finger(firstId + 1)] },
    { type: 'start', at: downAt + 10, touches: [finger(firstId + 2)] },
    {
      type: 'end',
      at: downAt + 80,
      touches: [finger(firstId), finger(firstId + 1), finger(firstId + 2)],
    },
  ];
  assert.deepEqual(play([...simultaneousTap(0, 80), ...threeFingerTap(200, 2)]).firedAt, []);
  assert.deepEqual(play([...threeFingerTap(0, 0), ...simultaneousTap(200, 280, 3)]).firedAt, []);
});

test('two fingers that never touch at the same time are not a two-finger tap', () => {
  const oneAfterTheOther = (downAt: number, firstId: number): GestureStep[] => [
    { type: 'start', at: downAt, touches: [finger(firstId)] },
    { type: 'end', at: downAt + 30, touches: [finger(firstId)] },
    { type: 'start', at: downAt + 40, touches: [finger(firstId + 1)] },
    { type: 'end', at: downAt + 70, touches: [finger(firstId + 1)] },
  ];
  assert.deepEqual(play([...oneAfterTheOther(0, 0), ...oneAfterTheOther(100, 2)]).firedAt, []);
  assert.deepEqual(play([...simultaneousTap(0, 80), ...oneAfterTheOther(200, 2)]).firedAt, []);
});

test('a single-finger tap between two two-finger taps breaks the pair', () => {
  assert.deepEqual(
    play([
      ...simultaneousTap(0, 80),
      { type: 'start', at: 100, touches: [finger(2)] },
      { type: 'end', at: 130, touches: [finger(2)] },
      ...simultaneousTap(160, 240, 3),
    ]).firedAt,
    [],
  );
});

test('a cancelled contact does not fire and forgets the first tap', () => {
  assert.deepEqual(
    play([
      ...simultaneousTap(0, 80),
      { type: 'start', at: 200, touches: [finger(2), finger(3)] },
      { type: 'cancel', touches: [finger(2), finger(3)] },
    ]).firedAt,
    [],
  );
  assert.deepEqual(
    play([
      ...simultaneousTap(0, 80),
      { type: 'start', at: 200, touches: [finger(2), finger(3)] },
      { type: 'cancel', touches: [finger(2), finger(3)] },
      ...simultaneousTap(300, 380, 4),
    ]).firedAt,
    [],
    'the tap after a cancel is a first tap',
  );

  // Only one finger cancelled: the other one lifting must not count as a fresh tap.
  const partial = play([
    ...simultaneousTap(0, 80),
    { type: 'start', at: 200, touches: [finger(2), finger(3)] },
    { type: 'cancel', touches: [finger(2)] },
    { type: 'end', at: 260, touches: [finger(3)] },
  ]);
  assert.deepEqual(partial.firedAt, []);
  assert.equal(partial.state.firstTapEndedAt, null);
});

test('a contact that started outside the chart is ruled out until every finger lifts', () => {
  assert.deepEqual(
    play([
      ...simultaneousTap(0, 80),
      { type: 'start', at: 200, touches: [finger(2)] },
      { type: 'start', at: 205, touches: [finger(3)], startedOnChart: false },
      { type: 'end', at: 260, touches: [finger(2), finger(3)] },
    ]).firedAt,
    [],
  );

  // The leftover finger lifting late is not a new contact, so it cannot pair with what follows.
  assert.deepEqual(
    play([
      { type: 'start', at: 0, touches: [finger(0), finger(1)], startedOnChart: false },
      { type: 'end', at: 40, touches: [finger(0)] },
      { type: 'start', at: 50, touches: [finger(2)] },
      { type: 'end', at: 90, touches: [finger(1), finger(2)] },
      ...simultaneousTap(150, 230, 3),
    ]).firedAt,
    [],
  );
});

test('an invalid contact followed by two valid taps still fires', () => {
  assert.deepEqual(
    play([
      { type: 'start', at: 0, touches: [finger(0), finger(1)] },
      { type: 'move', touches: [finger(0, 300, 300)] },
      { type: 'end', at: 80, touches: [finger(0), finger(1)] },
      ...simultaneousTap(200, 280, 2),
      ...simultaneousTap(400, 480, 4),
    ]).firedAt,
    [6],
  );
});

test('touches the detector never saw are ignored', () => {
  const result = play([
    ...simultaneousTap(0, 80),
    { type: 'end', at: 100, touches: [finger(9)] },
    { type: 'move', touches: [finger(9, 900, 900)] },
    ...simultaneousTap(200, 280, 2),
  ]);
  assert.deepEqual(result.firedAt, [5]);
});

test('a touchend that never arrived does not disable the gesture', () => {
  const lostFinger: GestureStep = { type: 'start', at: 0, touches: [finger(7)] };
  const freshTap = (downAt: number, firstId: number): GestureStep[] => [
    {
      type: 'start',
      at: downAt,
      touches: [finger(firstId), finger(firstId + 1)],
      noOtherFingerDown: true,
    },
    { type: 'end', at: downAt + 80, touches: [finger(firstId), finger(firstId + 1)] },
  ];
  // Without the hint, every later finger joins the stuck contact and nothing ever fires.
  assert.deepEqual(
    play([lostFinger, ...simultaneousTap(200, 280, 100), ...simultaneousTap(400, 480, 102)])
      .firedAt,
    [],
  );
  assert.deepEqual(play([lostFinger, ...freshTap(200, 100), ...freshTap(400, 102)]).firedAt, [4]);
});

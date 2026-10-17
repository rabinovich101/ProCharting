/**
 * Recognizes a two-finger double tap, the touch gesture that resets a chart pane's view.
 *
 * A two-finger tap is one contact in which exactly two fingers go down and both lift, each
 * moving at most TWO_FINGER_TAP_MAX_TRAVEL_PX, with at most TWO_FINGER_TAP_MAX_CONTACT_MS from
 * the first finger down to the last lift. Two such taps are a double tap when the second one
 * starts within TWO_FINGER_DOUBLE_TAP_MAX_GAP_MS of the first one's last lift.
 *
 * The caller passes each touch event's changed touches with the event's timestamp. Fingers may
 * arrive one per event or several in one event, and both forms give the same result.
 */

export const TWO_FINGER_TAP_MAX_TRAVEL_PX = 24;
export const TWO_FINGER_TAP_MAX_CONTACT_MS = 333;
export const TWO_FINGER_DOUBLE_TAP_MAX_GAP_MS = 300;

export interface TwoFingerTapTouch {
  identifier: number;
  clientX: number;
  clientY: number;
}

interface TrackedFinger {
  identifier: number;
  startX: number;
  startY: number;
}

export interface TwoFingerDoubleTapState {
  /** Fingers of the current contact that are still down. A contact ends when this empties. */
  fingersDown: readonly TrackedFinger[];
  /** How many fingers have gone down since the current contact began. */
  fingerCount: number;
  /** When the current contact's first finger went down. */
  contactStartedAt: number;
  /** False once the current contact can no longer be a tap, until all of its fingers lift. */
  contactIsTap: boolean;
  /** When the last finger of a two-finger tap still waiting for its pair lifted. */
  firstTapEndedAt: number | null;
}

export interface TwoFingerTapEndResult {
  state: TwoFingerDoubleTapState;
  isDoubleTap: boolean;
}

export const createTwoFingerDoubleTapState = (): TwoFingerDoubleTapState => ({
  fingersDown: [],
  fingerCount: 0,
  contactStartedAt: 0,
  contactIsTap: false,
  firstTapEndedAt: null,
});

const findFinger = (state: TwoFingerDoubleTapState, identifier: number) =>
  state.fingersDown.find((finger) => finger.identifier === identifier);

const hasTravelledTooFar = (
  state: TwoFingerDoubleTapState,
  touches: readonly TwoFingerTapTouch[],
) =>
  touches.some((touch) => {
    const finger = findFinger(state, touch.identifier);
    if (!finger) return false;
    return (
      Math.hypot(touch.clientX - finger.startX, touch.clientY - finger.startY) >
      TWO_FINGER_TAP_MAX_TRAVEL_PX
    );
  });

/**
 * Fingers went down. `startedOnChart` is false when they landed outside the chart canvases,
 * which rules the whole contact out. `noOtherFingerDown` is true when these are the only fingers
 * on the screen: the contact then starts fresh even if a lost touchend left a finger tracked,
 * which would otherwise keep every later contact from ever counting as a tap.
 */
export const trackTwoFingerTapStart = (
  state: TwoFingerDoubleTapState,
  touches: readonly TwoFingerTapTouch[],
  timeStamp: number,
  startedOnChart = true,
  noOtherFingerDown = false,
): TwoFingerDoubleTapState => {
  if (touches.length === 0) return state;

  const isNewContact = noOtherFingerDown || state.fingersDown.length === 0;
  const fingersDown = isNewContact ? [] : [...state.fingersDown];
  let fingerCount = isNewContact ? 0 : state.fingerCount;
  for (const touch of touches) {
    if (fingersDown.some((finger) => finger.identifier === touch.identifier)) continue;
    fingersDown.push({
      identifier: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
    });
    fingerCount += 1;
  }

  // A first tap that ended too long before this contact began can no longer pair with it.
  const firstTapEndedAt =
    isNewContact &&
    state.firstTapEndedAt !== null &&
    timeStamp - state.firstTapEndedAt > TWO_FINGER_DOUBLE_TAP_MAX_GAP_MS
      ? null
      : state.firstTapEndedAt;

  return {
    fingersDown,
    fingerCount,
    contactStartedAt: isNewContact ? timeStamp : state.contactStartedAt,
    contactIsTap: (isNewContact || state.contactIsTap) && startedOnChart && fingerCount <= 2,
    firstTapEndedAt,
  };
};

export const trackTwoFingerTapMove = (
  state: TwoFingerDoubleTapState,
  touches: readonly TwoFingerTapTouch[],
): TwoFingerDoubleTapState =>
  state.contactIsTap && hasTravelledTooFar(state, touches)
    ? { ...state, contactIsTap: false }
    : state;

/** Fingers lifted. `isDoubleTap` is true on the last lift of the second qualifying tap. */
export const trackTwoFingerTapEnd = (
  state: TwoFingerDoubleTapState,
  touches: readonly TwoFingerTapTouch[],
  timeStamp: number,
): TwoFingerTapEndResult => {
  const liftedTouches = touches.filter((touch) => findFinger(state, touch.identifier));
  if (liftedTouches.length === 0) return { state, isDoubleTap: false };

  const contactIsTap = state.contactIsTap && !hasTravelledTooFar(state, liftedTouches);
  const fingersDown = state.fingersDown.filter(
    (finger) => !liftedTouches.some((touch) => touch.identifier === finger.identifier),
  );
  if (fingersDown.length > 0) {
    return { state: { ...state, fingersDown, contactIsTap }, isDoubleTap: false };
  }

  const isTwoFingerTap =
    contactIsTap &&
    state.fingerCount === 2 &&
    timeStamp - state.contactStartedAt <= TWO_FINGER_TAP_MAX_CONTACT_MS;
  if (!isTwoFingerTap) return { state: createTwoFingerDoubleTapState(), isDoubleTap: false };

  // The pair is used up, so a third tap starts a new pair instead of firing again.
  if (state.firstTapEndedAt !== null) {
    return { state: createTwoFingerDoubleTapState(), isDoubleTap: true };
  }
  return {
    state: { ...createTwoFingerDoubleTapState(), firstTapEndedAt: timeStamp },
    isDoubleTap: false,
  };
};

/** The browser cancelled these fingers: the contact is not a tap and forgets any first tap. */
export const trackTwoFingerTapCancel = (
  state: TwoFingerDoubleTapState,
  touches: readonly TwoFingerTapTouch[],
): TwoFingerDoubleTapState => ({
  ...state,
  fingersDown: state.fingersDown.filter(
    (finger) => !touches.some((touch) => touch.identifier === finger.identifier),
  ),
  contactIsTap: false,
  firstTapEndedAt: null,
});

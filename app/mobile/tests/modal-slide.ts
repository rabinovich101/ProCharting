import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Wait until the `Modal` holding `screen` has finished sliding in.
 *
 * react-native-web slides a Modal up with a 250 ms CSS animation. A click on a control that is
 * still moving starts on the control and ends somewhere else, so the control takes focus and the
 * press never fires. Playwright's "stable" check does not prevent it: on a busy runner the sheet
 * can hold still for two frames before it starts to move (CI run 41283381352, `logIn` waiting
 * for the Email field after its button was clicked).
 *
 * The screen's position cannot tell: the Modal's first render is transparent and not yet fixed,
 * and already reads its resting y (0 for a full screen) before the slide has started. So the
 * screen counts as at rest when nothing it sits in is transparent and no animation runs on it or
 * around it. Any element inside the Modal will do, so a bottom `Sheet` without a testID can pass
 * the control about to be pressed.
 */
export async function waitForSlideIn(screen: Locator): Promise<void> {
  await expect(screen).toBeVisible();
  await expect
    .poll(
      () =>
        screen.evaluate((element) => {
          if (!element.checkVisibility({ opacityProperty: true })) return 'transparent';
          const sliding = document
            .getAnimations()
            .some(
              (animation) =>
                animation.playState !== 'finished' &&
                animation.effect instanceof KeyframeEffect &&
                animation.effect.target instanceof Element &&
                animation.effect.target.contains(element),
            );
          return sliding ? 'sliding' : 'at rest';
        }),
      { intervals: [50] },
    )
    .toBe('at rest');
}

export async function openMenu(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Menu', exact: true }).click();
  await waitForSlideIn(page.getByTestId('account-screen'));
}

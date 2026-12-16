/**
 * Example: gating a feature icon in a content script (like a hover bee icon).
 * Add "trial.js" before this file in your manifest content_scripts js array,
 * or message the background worker instead (recommended: one trial instance).
 */
const trial = Trial.createTrial({ apiBase: 'https://api.yourapp.com', trialDays: 5 });

async function onFeatureIconClick(imageEl) {
  const state = await trial.ensure(); // starts the 5-day trial on first click
  if (state.status === 'active') {
    openYourMenu(imageEl, `Free trial — ${state.daysLeft} day(s) left`);
  } else if (state.status === 'expired') {
    openSignupWall('Your 5-day free trial has ended. Create a free account to continue.');
  } else if (state.status === 'authenticated') {
    openYourMenu(imageEl);
  }
}

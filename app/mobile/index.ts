import { registerRootComponent } from 'expo';
import { createElement } from 'react';
import { MobileTelemetryBoundary } from './components/runtime-telemetry';
import { App } from './app/app';

registerRootComponent(() => createElement(MobileTelemetryBoundary, null, createElement(App)));

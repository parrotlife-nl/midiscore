import './ui/tokens.css';
import './ui/app.css';
import { App } from './ui/app';

const app = new App();
void app.init(document.getElementById('root')!);
(window as unknown as { midiscore: App }).midiscore = app;

import '@fontsource-variable/archivo/wdth.css';
import './styles.css';
import { Component, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { connect, openDemo, runPlayback } from './data/store.ts';

if (import.meta.env.VITE_DEMO || new URLSearchParams(location.search).has('demo')) openDemo();
else connect();

/** A blank page helps nobody: say what happened and offer the way back. */
class Safety extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="welcome">
        <h2>The page ran into a problem</h2>
        <p>{this.state.error.message}</p>
        <button className="action" onClick={() => location.reload()}>Reload</button>
      </main>
    );
  }
}

runPlayback();
createRoot(document.getElementById('root')!).render(<StrictMode><Safety><App /></Safety></StrictMode>);

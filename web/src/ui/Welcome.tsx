import { openDemo, useStore } from '../data/store.ts';

export function Welcome() {
  const source = useStore((s) => s.source);
  if (source !== 'offline') return null;
  return (
    <main className="welcome">
      <h2>The collector isn't running</h2>
      <p>It reads this computer's connections and sends them to this page. Nothing leaves your machine. Start it from the project folder:</p>
      <code>npm start</code>
      <p>This page connects by itself once it's up.</p>
      <button className="action" onClick={openDemo}>Show demo data</button>
    </main>
  );
}

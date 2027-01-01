import { useEffect, useRef, useState } from 'react';
import { pipelineApi } from '../../api/pipeline';
import { Markdown } from '../../lib/markdown';

const EXAMPLES = [
  'Which deals are most likely to close this month?',
  'Which deals have not progressed for more than 30 days?',
  'Which deals have weak BANT qualification?',
  'Which deals need CEO support?',
  'Which Enterprise deals are at risk?',
  'Which closing dates are unrealistic?',
  'What should each salesperson prioritize this week?',
  'What is required to achieve the quarterly sales target?',
];

type Turn = { role: 'user' | 'assistant'; content: string };

/** Questions about the pipeline, answered from the latest review and the HubSpot activity behind it. Read-only. */
export function PipelineAssistant({ available }: { available: boolean }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [turns, busy]);

  const ask = async (question: string) => {
    const q = question.trim();
    if (!q || busy) return;
    const next: Turn[] = [...turns, { role: 'user', content: q }];
    setTurns(next);
    setInput('');
    setError('');
    setBusy(true);
    try {
      const { answer } = await pipelineApi.ask(next.slice(-12));
      setTurns([...next, { role: 'assistant', content: answer }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The assistant could not answer');
    } finally {
      setBusy(false);
    }
  };

  if (!available) return <div className="card d">The assistant needs an AI key on the server (ANTHROPIC_API_KEY) and at least one finished review.</div>;
  return (
    <div className="card chat">
      <h2 className="st">Ask about the pipeline <span>answers cite HubSpot records and the weekly reviews · read-only</span></h2>
      <div className="msgs" ref={box} style={{ height: 460 }}>
        {!turns.length && (
          <div>
            <p className="d">Try one of these:</p>
            {EXAMPLES.map((e) => <button key={e} className="chip pr-ex" onClick={() => void ask(e)}>{e}</button>)}
          </div>
        )}
        {turns.map((t, i) => (t.role === 'user' ? <div key={i} className="m u">{t.content}</div> : <div key={i} className="m a md-msg"><Markdown text={t.content} /></div>))}
        {busy && <div className="m a w">Looking through the review and HubSpot activity…</div>}
      </div>
      {error && <div className="banner"><span>{error}</span></div>}
      <form className="chatbar" onSubmit={(e) => { e.preventDefault(); void ask(input); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask a question about the pipeline…" aria-label="Question" maxLength={4000} />
        <button className="send" type="submit" disabled={busy || !input.trim()} aria-label="Send">➤</button>
      </form>
    </div>
  );
}

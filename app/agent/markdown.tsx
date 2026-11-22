import type { ReactNode } from "react";

// A small, closed Markdown subset. Output is React text nodes only: no HTML, no
// links and no images, so text an agent repeats from a message cannot become
// markup, a tracking image or something to click.
function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const token = match[0];
    parts.push(token.startsWith("**") ? <strong key={match.index}>{token.slice(2, -2)}</strong> : <code key={match.index}>{token.slice(1, -1)}</code>);
    last = match.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
const isRule = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);

export function AgentMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: ReactNode[] = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index]!;
    if (!line.trim()) { index += 1; continue; }
    const key = index;
    if (line.includes("|") && index + 1 < lines.length && isRule(lines[index + 1]!)) {
      const head = cells(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index]!.includes("|") && lines[index]!.trim()) { rows.push(cells(lines[index]!)); index += 1; }
      blocks.push(<div key={key} className="agent-table" tabIndex={0} role="group" aria-label="Table"><table><thead><tr>{head.map((cell, i) => <th key={i} scope="col">{inline(cell)}</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}>{head.map((_, j) => <td key={j}>{inline(row[j] ?? "")}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    const list = /^\s*(?:[-*•]|\d+[.)])\s+/;
    if (list.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      while (index < lines.length && list.test(lines[index]!) && /^\s*\d/.test(lines[index]!) === ordered) { items.push(lines[index]!.replace(list, "")); index += 1; }
      const children = items.map((item, i) => <li key={i}>{inline(item)}</li>);
      blocks.push(ordered ? <ol key={key}>{children}</ol> : <ul key={key}>{children}</ul>);
      continue;
    }
    if (/^#{1,6}\s/.test(line)) { blocks.push(<p key={key} className="agent-subhead">{inline(line.replace(/^#{1,6}\s+/, ""))}</p>); index += 1; continue; }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index]!.trim() && !list.test(lines[index]!) && !/^#{1,6}\s/.test(lines[index]!) && !(lines[index]!.includes("|") && isRule(lines[index + 1] ?? ""))) { paragraph.push(lines[index]!.replace(/^>\s?/, "")); index += 1; }
    blocks.push(<p key={key}>{paragraph.flatMap((part, i) => i ? [<br key={`br${i}`} />, ...inline(part)] : inline(part))}</p>);
  }
  return <div className="agent-markdown">{blocks}</div>;
}

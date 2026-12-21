import type { SelectionAnalysis, SelectionAnalysisContext, SelectionAnalysisResponse, WritingPattern } from '@/utils/types';
import type { AnalysisSelection } from './inline';
import { analysisNotes, createBookmark, type SaveWord } from './bookmark';

type Analyze = (text: string, context?: SelectionAnalysisContext) => Promise<SelectionAnalysisResponse>;

export function createAnalysisCard(analyze: Analyze, save: SaveWord, canSave: () => boolean, reposition: () => void) {
  const element = document.createElement('section');
  element.className = 'uct-analysis-card';
  element.hidden = true;
  element.setAttribute('aria-labelledby', 'uct-analysis-title');

  const heading = document.createElement('div');
  heading.className = 'uct-analysis-heading';
  const title = document.createElement('h2');
  title.id = 'uct-analysis-title';
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'uct-analysis-close';
  closeButton.textContent = '×';
  closeButton.setAttribute('aria-label', '关闭解析');
  closeButton.addEventListener('click', close);
  const bookmark = createBookmark(save, reposition);
  bookmark.button.className = 'uct-analysis-action';
  heading.append(title, bookmark.button, closeButton);

  const body = document.createElement('div');
  body.className = 'uct-analysis-body';
  body.tabIndex = 0;
  const source = document.createElement('p');
  source.className = 'uct-analysis-source';
  source.dir = 'auto';
  const details = document.createElement('div');
  body.append(source, details);
  element.append(heading, body);

  let selection: AnalysisSelection | undefined;
  let revision = 0;

  function close() {
    revision++;
    bookmark.reset();
    selection = undefined;
    element.hidden = true;
    source.replaceChildren();
    details.replaceChildren();
  }

  function open(next: AnalysisSelection, fromKeyboard: boolean) {
    selection = next;
    element.hidden = false;
    body.scrollTop = 0;
    if (next.hint) {
      revision++;
      title.textContent = '解析';
      source.textContent = next.text;
      details.replaceChildren(status(next.hint));
      reposition();
    } else {
      void load();
    }
    if (fromKeyboard) closeButton.focus({ preventScroll: true });
  }

  async function load(context?: SelectionAnalysisContext) {
    const current = selection;
    if (!current) return;
    const request = ++revision;
    bookmark.reset();
    title.textContent = '解析';
    renderSource(source, current.text, context);
    body.scrollTop = 0;
    details.replaceChildren(status(context ? '正在结合原句解析…' : '正在解析…'));
    reposition();

    try {
      const result = await analyze(current.text, context);
      if (request !== revision) return;
      if (!result.ok) {
        showFailure(result.error.message, context);
        return;
      }
      title.textContent = RESULT_TITLES[result.result.kind];
      if (canSave()) bookmark.reset(() => ({
        text: current.text, context: current.context, postPath: current.postPath,
        meaning: result.result.meaning, notes: analysisNotes(result.result), contextual: Boolean(context),
      }));
      details.replaceChildren(...renderResult(result.result));
      if (!context && current.context && result.result.kind !== 'sentence') {
        const action = document.createElement('div');
        action.className = 'uct-analysis-context';
        const hint = status('会一并发送所在句');
        hint.id = 'uct-analysis-context-hint';
        const button = actionButton('结合原句', () => void load(current.context));
        button.setAttribute('aria-describedby', hint.id);
        action.append(button, hint);
        details.append(action);
      }
      reposition();
    } catch {
      if (request === revision) showFailure('解析暂时不可用，请重试。', context);
    }
  }

  function showFailure(message: string, context?: SelectionAnalysisContext) {
    details.replaceChildren(status(message), actionButton('重试', () => void load(context)));
    reposition();
  }

  return { element, open, close };
}

const RESULT_TITLES = { word: '单词解析', phrase: '短语解析', sentence: '句子解析' };

function renderSource(source: HTMLElement, text: string, context?: SelectionAnalysisContext) {
  if (!context) {
    source.textContent = text;
    return;
  }
  const focus = document.createElement('mark');
  focus.textContent = text;
  source.replaceChildren(context.text.slice(0, context.start), focus, context.text.slice(context.start + text.length));
}

function renderResult(result: SelectionAnalysis): HTMLElement[] {
  if (result.kind === 'sentence') {
    const grammar: HTMLElement[] = [];
    if (result.grammar.length) grammar.push(itemList(result.grammar));
    if (result.writingPattern) grammar.push(writingPatternBlock(result.writingPattern));
    return [
      section('句意', [paragraph(result.meaning)]),
      ...(grammar.length ? [section('语法', grammar)] : []),
      ...(result.vocabulary.length ? [section('重点词和搭配', [itemList(result.vocabulary)])] : []),
    ];
  }

  const meaning: HTMLElement[] = [];
  if (result.kind === 'word') {
    const form = paragraph(`${result.headword} · ${result.partOfSpeech}`);
    form.className = 'uct-analysis-form';
    meaning.push(form);
  }
  meaning.push(paragraph(result.meaning));
  const resultSections = [section(result.kind === 'word' ? '词义' : '短语含义', meaning)];
  if (result.usage) resultSections.push(section('用法', [paragraph(result.usage)]));
  return resultSections;
}

function writingPatternBlock(pattern: WritingPattern): HTMLElement {
  const block = document.createElement('section');
  block.className = 'uct-writing-pattern';
  const heading = document.createElement('h4');
  heading.textContent = '写作句式';
  const template = paragraph(pattern.template);
  template.className = 'uct-writing-template';
  const label = document.createElement('h5');
  label.textContent = '套用示例';
  const example = paragraph(pattern.example);
  example.lang = 'en';
  const meaning = paragraph(pattern.exampleMeaning);
  meaning.className = 'uct-writing-meaning';
  block.append(heading, template, paragraph(pattern.guidance), label, example, meaning);
  return block;
}

function paragraph(text: string): HTMLParagraphElement {
  const element = document.createElement('p');
  element.textContent = text;
  element.dir = 'auto';
  return element;
}

function status(text: string): HTMLParagraphElement {
  const element = paragraph(text);
  element.className = 'uct-analysis-status';
  element.setAttribute('role', 'status');
  return element;
}

function section(label: string, content: HTMLElement[]): HTMLElement {
  const element = document.createElement('section');
  element.className = 'uct-analysis-section';
  const heading = document.createElement('h3');
  heading.textContent = label;
  element.append(heading, ...content);
  return element;
}

function itemList(items: { text: string; explanation: string }[]): HTMLElement {
  const list = document.createElement('ul');
  for (const { text, explanation } of items) {
    const item = document.createElement('li');
    const reference = document.createElement('strong');
    reference.textContent = text;
    reference.dir = 'auto';
    item.append(reference, '　', explanation);
    list.append(item);
  }
  return list;
}

function actionButton(text: string, run: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'uct-analysis-action';
  button.textContent = text;
  button.addEventListener('click', (event) => {
    if (event.isTrusted) run();
  });
  return button;
}

export const ANALYSIS_CARD_STYLES = `
  .uct-analysis-card {
    box-sizing: border-box;
    position: fixed;
    left: 0;
    top: 0;
    z-index: 2147483647;
    display: flex;
    flex-direction: column;
    inline-size: min(380px, calc(100vw - 16px));
    max-block-size: min(460px, calc(100dvh - 16px));
    overflow: hidden;
    color-scheme: light;
    background: #fff;
    color: #1f2937;
    border: 1px solid #dce4f2;
    border-radius: 12px;
    box-shadow: 0 8px 28px rgb(31 41 55 / 20%);
    font: 400 13px/1.55 system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif;
    text-align: start;
    user-select: text;
  }
  .uct-analysis-card[hidden] { display: none; }
  .uct-analysis-heading {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 8px 12px 8px 14px;
    border-bottom: 1px solid #dce4f2;
  }
  .uct-analysis-heading h2 { margin: 0 auto 0 0; font-size: 14px; font-weight: 650; }
  .uct-analysis-heading button:disabled { color: #526075; background: transparent; cursor: default; }
  .uct-analysis-close, .uct-analysis-action {
    color: #315fd7;
    border: 0;
    border-radius: 6px;
    font: inherit;
    cursor: pointer;
  }
  .uct-analysis-close { background: transparent; inline-size: 28px; block-size: 28px; padding: 0; font-size: 21px; line-height: 1; }
  .uct-analysis-action { background: #eaf0ff; padding: 4px 8px; font-weight: 600; }
  .uct-analysis-close:hover, .uct-analysis-action:hover { background: #dae6ff; }
  .uct-analysis-card button:focus-visible { outline: 2px solid #315fd7; outline-offset: 2px; }
  .uct-analysis-body { min-block-size: 0; padding: 12px 14px 14px; overflow: auto; overscroll-behavior: contain; }
  .uct-analysis-body:focus-visible { outline: 2px solid #315fd7; outline-offset: -2px; }
  .uct-analysis-body p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .uct-analysis-body .uct-analysis-source {
    padding: 8px 10px;
    margin-block-end: 10px;
    border-radius: 7px;
    background: #f2f5fd;
  }
  .uct-analysis-source mark { background: #dce7ff; color: inherit; border-radius: 2px; }
  .uct-analysis-section + .uct-analysis-section { margin-block-start: 10px; }
  .uct-analysis-section h3 { margin: 0 0 3px; color: #526075; font-size: 12px; font-weight: 650; }
  .uct-analysis-section .uct-analysis-form { margin-block-end: 2px; font-weight: 600; }
  .uct-analysis-section ul { margin: 0; padding-inline-start: 16px; overflow-wrap: anywhere; }
  .uct-analysis-section li + li { margin-block-start: 4px; }
  .uct-writing-pattern { margin-block-start: 8px; padding: 8px 10px; border-radius: 7px; background: #f2f5fd; }
  .uct-writing-pattern h4 { margin: 0 0 4px; color: #315fd7; font-size: 12px; font-weight: 650; }
  .uct-writing-pattern .uct-writing-template { margin-block-end: 4px; font-weight: 600; }
  .uct-writing-pattern h5 { margin: 7px 0 2px; color: #526075; font-size: 12px; font-weight: 600; }
  .uct-writing-pattern .uct-writing-meaning { color: #526075; }
  .uct-analysis-body .uct-analysis-status { color: #526075; }
  .uct-analysis-status + .uct-analysis-action { margin-block-start: 7px; }
  .uct-analysis-context { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 9px; margin-block-start: 12px; }
  .uct-analysis-context p { font-size: 12px; }
`;

'use client';

import { isValidElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { animate, useMotionValue, useMotionValueEvent, useReducedMotion } from 'motion/react';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowDown01Icon,
  Attachment01Icon,
  Calendar03Icon,
  ChartLineData01Icon,
  File02Icon,
  Globe02Icon,
  HelpCircleIcon,
  Mail01Icon,
  Mic01Icon,
  PlusSignIcon,
  Shield01Icon,
  ShieldAlertIcon,
  SparklesIcon,
  Tick02Icon
} from '@hugeicons/core-free-icons';
import { promptTextSegments } from '../composer-links';
import { AttachmentStrip } from '../AttachmentStrip';
import { Button } from './Button';
import './PromptBar.css';

const ARROW_UP = [12, 4.5, 18.5, 11, 14.25, 11, 14.25, 19.5, 9.75, 19.5, 9.75, 11, 5.5, 11];
const SQUARE = [12, 6, 18, 6, 18, 12, 18, 18, 6, 18, 6, 12, 6, 6];
const EASE_IN_OUT = [0.77, 0, 0.175, 1];
const LINE = 22;
const EDGE = 11;
const EDITOR_LINE_SENTINEL = '\u200b';

const DEFAULT_SOURCES = [
  {
    key: 'files',
    name: 'Photos & files',
    description: 'Upload from this device',
    icon: Attachment01Icon,
    attach: true
  },
  { key: 'web', name: 'Web search', description: 'Live results', icon: Globe02Icon },
  { key: 'sales', name: 'Sales data', description: 'Revenue and churn', icon: ChartLineData01Icon },
  { key: 'docs', name: 'Documents', description: 'Specs, notes, briefs', icon: File02Icon },
  { key: 'mail', name: 'Mail', description: 'Read and draft mail', icon: Mail01Icon },
  { key: 'calendar', name: 'Calendar', description: 'Events and availability', icon: Calendar03Icon }
];
const DEFAULT_COMMANDS = [
  { key: 'summarize', name: '/summarize', description: 'Digest the thread so far' },
  { key: 'compare', name: '/compare', description: 'Two options side by side' },
  { key: 'draft', name: '/draft', description: 'Write a first version' },
  { key: 'explain', name: '/explain', description: 'A plain-language walkthrough' },
  { key: 'tasks', name: '/tasks', description: 'Turn this into a to-do list' }
];
const DEFAULT_MODELS = [
  { key: 'nova-3', name: 'Nova 3', tag: 'Flagship' },
  { key: 'nova-mini', name: 'Nova Mini', tag: 'Fast' },
  { key: 'nova-2', name: 'Nova 2', tag: 'Legacy' }
];
const DEFAULT_EFFORTS = ['Low', 'Medium', 'High', 'Extra', 'Max'];

const mix = (a, b, t) => a + (b - a) * t;
const pathAt = (a, b, t) => {
  let d = '';
  for (let i = 0; i < a.length; i += 2) {
    d += `${i ? 'L' : 'M'}${mix(a[i], b[i], t).toFixed(2)} ${mix(a[i + 1], b[i + 1], t).toFixed(2)}`;
  }
  return `${d}Z`;
};

const parseToken = draft => {
  const m = /(^|\s)([@/])([\w-]*)$/.exec(draft);
  if (!m) return null;
  return { kind: m[2] === '@' ? 'at' : 'slash', query: m[3].toLowerCase(), start: m.index + m[1].length };
};

function appendTextWithBreaks(parent, text) {
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    if (line) parent.append(document.createTextNode(line));
    if (index < lines.length - 1) {
      parent.append(document.createElement('br'));
      if (index === lines.length - 2 && lines[index + 1] === '') {
        parent.append(document.createTextNode(EDITOR_LINE_SENTINEL));
      }
    }
  });
}

function editorText(node) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let text = '';
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (current.nodeType === Node.TEXT_NODE) {
      text += (current.textContent ?? '').replaceAll(EDITOR_LINE_SENTINEL, '');
    } else if (current.nodeName === 'BR') {
      text += '\n';
    }
  }
  return text;
}

function editorSelection(editor) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return undefined;

  const beforeStart = document.createRange();
  beforeStart.selectNodeContents(editor);
  beforeStart.setEnd(range.startContainer, range.startOffset);

  const beforeEnd = document.createRange();
  beforeEnd.selectNodeContents(editor);
  beforeEnd.setEnd(range.endContainer, range.endOffset);

  return {
    start: editorText(beforeStart.cloneContents()).length,
    end: editorText(beforeEnd.cloneContents()).length
  };
}

function editorPoint(editor, target) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let remaining = target;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      const length = node.textContent?.length ?? 0;
      if (remaining <= length) return { container: node, offset: remaining };
      remaining -= length;
      continue;
    }
    if (node.nodeName !== 'BR') continue;
    if (remaining === 0) {
      const parent = node.parentNode;
      if (parent) return { container: parent, offset: Array.prototype.indexOf.call(parent.childNodes, node) };
    }
    remaining -= 1;
    if (remaining === 0) {
      const parent = node.parentNode;
      if (parent) return { container: parent, offset: Array.prototype.indexOf.call(parent.childNodes, node) + 1 };
    }
  }
  return undefined;
}

function restoreEditorSelection(editor, selection) {
  const range = document.createRange();
  const start = editorPoint(editor, selection.start);
  const end = editorPoint(editor, selection.end);
  if (!start || !end) {
    range.selectNodeContents(editor);
    range.collapse(false);
  } else {
    range.setStart(start.container, start.offset);
    range.setEnd(end.container, end.offset);
  }

  const activeSelection = window.getSelection();
  activeSelection?.removeAllRanges();
  activeSelection?.addRange(range);
}

function renderEditorContent(editor, value, selection = editorSelection(editor)) {
  const segments = promptTextSegments(value);
  const hasLinks = segments.some(segment => segment.kind === 'link');
  const fragment = document.createDocumentFragment();

  for (const segment of segments) {
    if (segment.kind === 'text') {
      appendTextWithBreaks(fragment, segment.text);
      continue;
    }

    const link = document.createElement('span');
    link.className = 'prompt-editor-link';

    const icon = document.createElement('span');
    icon.className = 'prompt-editor-link-icon';
    icon.contentEditable = 'false';
    icon.setAttribute('aria-hidden', 'true');

    link.append(icon, document.createTextNode(segment.text));
    fragment.append(link);
  }

  editor.replaceChildren(fragment);
  editor.dataset.renderValue = value;
  editor.dataset.hasLinks = hasLinks ? 'true' : 'false';
  if (selection) restoreEditorSelection(editor, selection);
}

function normalizeEditorValue(value) {
  return value.trim().length === 0 ? '' : value;
}

function clearEditor(editor) {
  editor.replaceChildren();
  editor.dataset.renderValue = '';
  editor.dataset.hasLinks = 'false';
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function historyGroupFor(inputType) {
  if (inputType?.startsWith('insertText')) return 'insert-text';
  if (inputType?.startsWith('delete')) return 'delete';
  return inputType || 'edit';
}

const renderIcon = (icon, size) =>
  isValidElement(icon) ? icon : <HugeiconsIcon icon={icon} size={size} strokeWidth={1.8} />;

function SendGlyph({ busy, morphDuration, squash, tilt }) {
  const reduce = useReducedMotion();
  const svgRef = useRef(null);
  const pathRef = useRef(null);
  const dir = useRef(busy ? 1 : -1);
  const t = useMotionValue(busy ? 1 : 0);

  useEffect(() => {
    const target = busy ? 1 : 0;
    dir.current = busy ? 1 : -1;
    if (t.get() === target) return undefined;
    const controls = animate(
      t,
      target,
      reduce ? { duration: 0 } : { duration: morphDuration / 1000, ease: EASE_IN_OUT }
    );
    return () => controls.stop();
  }, [busy, morphDuration, reduce, t]);

  useMotionValueEvent(t, 'change', v => {
    pathRef.current?.setAttribute('d', pathAt(ARROW_UP, SQUARE, v));
    const goo = reduce ? 0 : Math.sin(v * Math.PI);
    const sx = 1 - squash * goo;
    if (svgRef.current) {
      svgRef.current.style.transform = goo ? `rotate(${dir.current * tilt * goo}deg) scale(${sx}, ${1 / sx})` : '';
    }
  });

  return (
    <svg
      ref={svgRef}
      className="prompt-bar__glyph"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
    >
      <path ref={pathRef} d={pathAt(ARROW_UP, SQUARE, t.get())} />
    </svg>
  );
}

export default function PromptBar({
  placeholder = 'Ask anything',
  sources = DEFAULT_SOURCES,
  commands = DEFAULT_COMMANDS,
  models = DEFAULT_MODELS,
  model: controlledModel,
  defaultModel = '',
  efforts = DEFAULT_EFFORTS,
  defaultEffort = '',
  accessModes = [],
  accessMode: controlledAccessMode,
  defaultAccessMode = '',
  value,
  defaultValue = '',
  onValueChange,
  attachments: controlledAttachments,
  defaultAttachments = [],
  onAttachmentsChange,
  onModelChange,
  onEffortChange,
  onAccessModeChange,
  busy = false,
  disabled = false,
  onSend,
  onStop,
  onAttach,
  onDropFiles,
  onDictate,
  ariaLabel = 'Prompt',
  sendLabel = 'Send',
  stopLabel = 'Stop',
  addLabel = 'Add files and sources',
  sourcesLabel = 'Sources',
  commandsLabel = 'Commands',
  modelsLabel = 'Models',
  effortLabel = 'Effort',
  accessModeLabel = 'Access',
  accessModesLabel = 'How Barn should operate',
  accessModeScopeLabel = '',
  background = 'var(--composer-bg)',
  color = 'var(--text)',
  menuBackground = 'var(--panel-raised)',
  sparkColor = 'var(--accent)',
  sparkBoost = 1,
  width = 400,
  radius = 16,
  maxRows = 5,
  morphDuration = 240,
  squash = 0.12,
  tilt = 8,
  pressScale = 0.96,
  className = ''
}) {
  const reduce = useReducedMotion();
  const rootRef = useRef(null);
  const inputRef = useRef(null);
  const glowRef = useRef(null);
  const sparkRef = useRef(null);
  const typing = useRef({ energy: 0, strokes: 0 });
  const boost = useRef(sparkBoost);
  boost.current = sparkBoost;
  const rowRefs = useRef([]);
  const lastOpen = useRef(null);
  const dictation = useRef(0);
  const composingRef = useRef(false);
  const undoStack = useRef([]);
  const redoStack = useRef([]);
  const historyGroup = useRef(null);
  const lastHistoryAt = useRef(0);
  const userEditInFlight = useRef(false);
  const latest = useRef({});
  latest.current = {
    onSend,
    onStop,
    onAttach,
    onDropFiles,
    onDictate,
    onValueChange,
    onAttachmentsChange,
    onModelChange,
    onEffortChange,
    onAccessModeChange
  };

  const [internalDraft, setInternalDraft] = useState(defaultValue);
  const [internalAttachments, setInternalAttachments] = useState(defaultAttachments);
  const [modelKey, setModelKey] = useState(defaultModel);
  const [plusOpen, setPlusOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [effortOpen, setEffortOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const [accessModeKey, setAccessModeKey] = useState(defaultAccessMode || accessModes[0]?.key || '');
  const [effortIndex, setEffortIndex] = useState(() => {
    const i = efforts.indexOf(defaultEffort);
    return i >= 0 ? i : Math.max(0, Math.floor((efforts.length - 1) / 2));
  });
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [listening, setListening] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const draft = value ?? internalDraft;
  const attachments = controlledAttachments ?? internalAttachments;
  const hasWebLinks = promptTextSegments(draft).some(segment => segment.kind === 'link');
  const lastDraftRef = useRef(draft);

  const setDraft = next => {
    if (value === undefined) setInternalDraft(next);
    latest.current.onValueChange?.(next);
  };

  const setAttachments = next => {
    const resolved = typeof next === 'function' ? next(attachments) : next;
    if (controlledAttachments === undefined) setInternalAttachments(resolved);
    latest.current.onAttachmentsChange?.(resolved);
  };

  const recordUserEdit = inputType => {
    const now = performance.now();
    const group = historyGroupFor(inputType);
    const selection = editorSelection(inputRef.current);
    if (historyGroup.current === group && now - lastHistoryAt.current < 750) {
      lastHistoryAt.current = now;
      userEditInFlight.current = true;
      return;
    }
    undoStack.current.push({ value: draft, selection });
    if (undoStack.current.length > 100) undoStack.current.shift();
    redoStack.current = [];
    historyGroup.current = group;
    lastHistoryAt.current = now;
    userEditInFlight.current = true;
  };

  const applyHistory = entry => {
    const editor = inputRef.current;
    if (!editor) return;
    editor.focus({ preventScroll: true });
    userEditInFlight.current = true;
    setDraft(entry.value);
    if (entry.value.length === 0) clearEditor(editor);
    else renderEditorContent(editor, entry.value, entry.selection);
    lastDraftRef.current = entry.value;
    historyGroup.current = null;
    lastHistoryAt.current = 0;
  };

  const undo = () => {
    const entry = undoStack.current.pop();
    if (!entry) return;
    redoStack.current.push({ value: draft, selection: editorSelection(inputRef.current) });
    applyHistory(entry);
  };

  const redo = () => {
    const entry = redoStack.current.pop();
    if (!entry) return;
    undoStack.current.push({ value: draft, selection: editorSelection(inputRef.current) });
    applyHistory(entry);
  };

  useEffect(() => {
    if (draft === lastDraftRef.current) return;
    if (!userEditInFlight.current) {
      undoStack.current = [];
      redoStack.current = [];
      historyGroup.current = null;
      lastHistoryAt.current = 0;
    }
    userEditInFlight.current = false;
    lastDraftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    if (controlledModel === undefined && defaultModel !== '') setModelKey(defaultModel);
  }, [controlledModel, defaultModel]);

  useEffect(() => {
    const next = efforts.indexOf(defaultEffort);
    if (next >= 0) setEffortIndex(next);
  }, [defaultEffort, efforts]);

  const selectedModelKey = controlledModel ?? modelKey;
  const selectedModel = models.find(m => m.key === selectedModelKey) ?? models[0];
  const selectedAccessModeKey = controlledAccessMode ?? accessModeKey;
  const selectedAccessMode = accessModes.find(mode => mode.key === selectedAccessModeKey) ?? accessModes[0];
  const token = dismissed ? null : parseToken(draft);
  const open = plusOpen
    ? 'at'
    : (token?.kind ?? (accessOpen ? 'access' : modelOpen ? 'model' : effortOpen ? 'effort' : null));
  const query = plusOpen ? '' : (token?.query ?? '');
  const list = useMemo(() => {
    if (open === 'at') return sources.filter(s => s.name.toLowerCase().includes(query));
    if (open === 'slash') return commands.filter(c => c.name.replace(/^\//, '').toLowerCase().startsWith(query));
    if (open === 'model') return models;
    if (open === 'access') return accessModes;
    return [];
  }, [open, query, sources, commands, models, accessModes]);
  const cursor = Math.min(active, Math.max(0, list.length - 1));
  const canSend = !disabled && (draft.trim().length > 0 || attachments.length > 0);
  const armed = busy || canSend;
  const level = efforts[effortIndex] ?? '';
  const maxed = efforts.length > 1 && effortIndex === efforts.length - 1;

  const focusInput = () => inputRef.current?.focus({ preventScroll: true });
  const closeMenus = useCallback(() => {
    setPlusOpen(false);
    setModelOpen(false);
    setEffortOpen(false);
    setAccessOpen(false);
  }, []);

  useLayoutEffect(() => {
    const glow = glowRef.current;
    if (!glow || !open) return;
    const row = rowRefs.current[cursor];
    if (!row) {
      glow.style.opacity = '0';
      return;
    }
    const fresh = lastOpen.current !== open;
    lastOpen.current = open;
    if (fresh) glow.style.transition = 'none';
    glow.style.top = `${row.offsetTop}px`;
    glow.style.height = `${row.offsetHeight}px`;
    glow.style.opacity = '1';
    if (fresh) {
      void glow.offsetHeight;
      glow.style.transition = '';
    }
  }, [open, cursor, list]);
  useEffect(() => {
    if (!open) lastOpen.current = null;
  }, [open]);

  useEffect(() => {
    if (!plusOpen && !modelOpen && !effortOpen && !accessOpen) return undefined;
    const onDown = e => {
      if (!rootRef.current?.contains(e.target)) closeMenus();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [plusOpen, modelOpen, effortOpen, accessOpen, closeMenus]);

  useLayoutEffect(() => {
    const editor = inputRef.current;
    if (!editor || composingRef.current) return;
    if (editor.dataset.renderValue === draft && editor.dataset.hasLinks === (hasWebLinks ? 'true' : 'false')) {
      return;
    }
    if (!hasWebLinks && editor.textContent === draft && editor.dataset.hasLinks !== 'true') {
      editor.dataset.renderValue = draft;
      editor.dataset.hasLinks = 'false';
      return;
    }
    renderEditorContent(editor, draft);
  }, [draft, hasWebLinks]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = '0px';
    const max = LINE * maxRows;
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  }, [draft, maxRows]);

  useEffect(
    () => () => {
      dictation.current += 1;
    },
    []
  );

  useEffect(() => {
    const canvas = sparkRef.current;
    if (!maxed || reduce || !canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    typing.current.strokes = 0;
    let raf = 0;
    let last = performance.now();
    let w = 0;
    let h = 0;
    let due = 0;
    let speed = 1;
    let pulse = 0;
    const parts = [];
    let resizePending = false;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = rect.width;
      h = rect.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const spawn = burst => {
      parts.push({
        x: Math.random() * w,
        y: burst ? h * (0.2 + Math.random() * 0.8) : h + 3,
        r: 0.9 + Math.random() * 1.1,
        vy: -(7 + Math.random() * 9),
        sway: (Math.random() - 0.5) * 10,
        phase: Math.random() * Math.PI * 2,
        life: burst ? Math.random() * 1.2 : 0,
        span: 2.4 + Math.random() * 2.4
      });
    };
    const tick = now => {
      if (resizePending) {
        resizePending = false;
        resize();
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const typed = typing.current;
      const gain = boost.current;
      typed.energy *= Math.exp(-dt / 0.8);
      pulse *= Math.exp(-dt / 0.16);
      if (typed.strokes > 0) {
        typed.strokes = 0;
        if (gain > 0) pulse = 1;
      }
      const energy = typed.energy * gain;
      speed += (1 + energy * 6 - speed) * (1 - Math.exp(-dt / 0.15));
      due += dt;
      while (due > 0.14) {
        due -= 0.14;
        if (parts.length < 30) spawn(false);
      }
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = sparkColor;
      ctx.shadowColor = sparkColor;
      ctx.shadowBlur = 6 + energy * 10 + pulse * 6;
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const p = parts[i];
        p.life += dt;
        if (p.life > p.span) {
          parts.splice(i, 1);
          continue;
        }
        const k = p.life / p.span;
        const twinkle = 0.7 + 0.3 * Math.sin((now / 160) * (1 + energy) + p.phase);
        p.y += p.vy * dt * speed;
        if (p.y < -4) {
          p.y = h + 3;
          p.x = Math.random() * w;
        }
        const edge = Math.min(1, Math.max(0, p.y / 14), Math.max(0, (h - p.y) / 14));
        ctx.globalAlpha = Math.min(1, Math.sin(k * Math.PI) * (0.9 + energy * 0.25) * twinkle) * edge;
        ctx.beginPath();
        ctx.arc(
          p.x + Math.sin((now / 900) * (1 + energy * 0.8) + p.phase) * p.sway,
          p.y,
          p.r * twinkle * (1 + energy * 0.35),
          0,
          Math.PI * 2
        );
        ctx.fill();
      }
      raf = requestAnimationFrame(tick);
    };
    resize();
    for (let i = 0; i < 26; i += 1) spawn(true);
    const ro = new ResizeObserver(() => {
      resizePending = true;
    });
    ro.observe(canvas);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      ctx.clearRect(0, 0, w, h);
    };
  }, [maxed, reduce, sparkColor]);

  const setEffort = i => {
    const next = Math.max(0, Math.min(efforts.length - 1, i));
    if (next === effortIndex) return;
    setEffortIndex(next);
    latest.current.onEffortChange?.(efforts[next]);
  };
  const effortFromPointer = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    const k = (e.clientX - rect.left - EDGE) / Math.max(1, rect.width - 2 * EDGE);
    setEffort(Math.round(k * (efforts.length - 1)));
  };
  const onEffortKey = e => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (step) {
      e.preventDefault();
      setEffort(effortIndex + step);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setEffort(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setEffort(efforts.length - 1);
    } else if (e.key === 'Escape') {
      setEffortOpen(false);
      focusInput();
    }
  };
  const stepAt = i => `calc(${EDGE}px + (100% - ${EDGE * 2}px) * ${i / Math.max(1, efforts.length - 1)})`;
  const fillAt = i => (i === efforts.length - 1 ? '100%' : `calc(${stepAt(i)} + 7px)`);

  const pick = row => {
    if (open === 'access') {
      if (controlledAccessMode === undefined) setAccessModeKey(row.key);
      setAccessOpen(false);
      latest.current.onAccessModeChange?.(row.key);
      focusInput();
      return;
    }
    if (open === 'model') {
      if (controlledModel === undefined) setModelKey(row.key);
      setModelOpen(false);
      latest.current.onModelChange?.(row.key);
      focusInput();
      return;
    }
    const head = token ? draft.slice(0, token.start) : draft;
    if (row.attach) {
      if (head !== draft) recordUserEdit('insertFromAttachToken');
      setDraft(head);
      Promise.resolve(latest.current.onAttach?.()).then(files => {
        if (!files) return;
        setAttachments(a => [...a, ...(Array.isArray(files) ? files : [files])]);
      });
    } else if (open === 'at') {
      recordUserEdit('insertFromSource');
      setDraft(`${head}@${row.name} `);
    } else {
      recordUserEdit('insertFromCommand');
      setDraft(`${head}${row.name} `);
    }
    setPlusOpen(false);
    setDismissed(false);
    focusInput();
  };

  const send = () => {
    if (!canSend || busy) return;
    latest.current.onSend?.(draft.trim(), { attachments: [...attachments], model: selectedModel, effort: level });
    setDraft('');
    setAttachments([]);
    setDismissed(false);
    closeMenus();
    focusInput();
  };

  const toggleListen = () => {
    if (listening) {
      dictation.current += 1;
      setListening(false);
      return;
    }
    const seq = ++dictation.current;
    setListening(true);
    Promise.resolve(latest.current.onDictate?.()).then(
      text => {
        if (seq !== dictation.current) return;
        setListening(false);
        if (text) {
          recordUserEdit('insertFromDictation');
          setDraft(d => (d.trim() ? `${d.trimEnd()} ${text}` : text));
        }
        focusInput();
      },
      () => {
        if (seq === dictation.current) setListening(false);
      }
    );
  };

  const insertPlainText = text => {
    const editor = inputRef.current;
    if (!editor) return;
    editor.focus();
    recordUserEdit(text === '\n' ? 'insertLineBreak' : 'insertFromPaste');

    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 && editor.contains(selection.anchorNode)
      ? selection.getRangeAt(0)
      : document.createRange();
    if (range.startContainer === document || !editor.contains(range.startContainer)) {
      range.selectNodeContents(editor);
      range.collapse(false);
    }

    const inserted = document.createDocumentFragment();
    appendTextWithBreaks(inserted, text);
    const lastNode = inserted.lastChild;
    range.deleteContents();
    range.insertNode(inserted);
    if (lastNode) range.setStartAfter(lastNode);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);

    setDraft(editorText(editor));
  };

  const onKeyDown = e => {
    if (e.nativeEvent.isComposing) return;
    const modifier = e.metaKey || e.ctrlKey;
    const key = e.key.toLocaleLowerCase();
    if (modifier && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (modifier && key === 'y') {
      e.preventDefault();
      redo();
      return;
    }
    if (open && list.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((cursor + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length);
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        pick(list[cursor]);
        return;
      }
    }
    if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        setDismissed(true);
        closeMenus();
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) {
        insertPlainText('\n');
        return;
      }
      send();
    }
  };

  const down = e => {
    if (e.button !== 0 || !armed) return;
    setPressed(true);
  };
  const up = () => setPressed(false);
  const onDragOver = event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    setDragActive(true);
  };
  const onDragLeave = event => {
    if (!rootRef.current?.contains(event.relatedTarget)) setDragActive(false);
  };
  const onDrop = event => {
    event.preventDefault();
    setDragActive(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) latest.current.onDropFiles?.(files);
  };

  return (
    <div
      ref={rootRef}
      className={`prompt-bar${className ? ` ${className}` : ''}${dragActive ? ' prompt-bar--dragging' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      data-busy={busy ? '' : undefined}
      data-disabled={disabled ? '' : undefined}
      data-max={maxed ? '' : undefined}
      style={{
        '--pb-bg': background,
        '--pb-ink': color,
        '--pb-menu': menuBackground,
        '--pb-w': `${width}px`,
        '--pb-radius': `${radius}px`,
        '--pb-spark': sparkColor,
        '--pb-press': pressScale
      }}
    >
      {open ? (
        <div
          className="prompt-bar__menu"
          role={open === 'effort' ? 'dialog' : 'listbox'}
          aria-label={
            open === 'at'
              ? sourcesLabel
              : open === 'slash'
                ? commandsLabel
                : open === 'model'
                  ? modelsLabel
                  : open === 'access'
                    ? accessModesLabel
                    : effortLabel
          }
          data-kind={open}
        >
          {open === 'access' ? (
            <>
              <div className="prompt-bar__access-head">
                <span>{accessModesLabel}</span>
                {accessModeScopeLabel ? <span className="prompt-bar__access-scope">{accessModeScopeLabel}</span> : null}
              </div>
              <span ref={glowRef} className="prompt-bar__glow" aria-hidden="true" />
              {accessModes.map((mode, i) => (
                <Button
                  key={mode.key}
                  ref={el => {
                    rowRefs.current[i] = el;
                  }}
                  type="button"
                  size="sm"
                  variant="ghost"
                  role="option"
                  aria-selected={mode.key === selectedAccessMode?.key}
                  className="prompt-bar__row prompt-bar__access-row"
                  data-warning={mode.warning ? '' : undefined}
                  onMouseDown={e => e.preventDefault()}
                  onPointerEnter={() => setActive(i)}
                  onClick={() => pick(mode)}
                >
                  <span className="prompt-bar__row-icon">
                    <HugeiconsIcon
                      icon={mode.warning ? ShieldAlertIcon : Shield01Icon}
                      size={16}
                      strokeWidth={1.9}
                    />
                  </span>
                  <span className="prompt-bar__access-copy">
                    <span className="prompt-bar__row-name">{mode.name}</span>
                    <span className="prompt-bar__row-desc">{mode.description}</span>
                  </span>
                  <span className="prompt-bar__row-check" data-on={mode.key === selectedAccessMode?.key ? '' : undefined}>
                    <HugeiconsIcon icon={Tick02Icon} size={14} strokeWidth={2.4} />
                  </span>
                </Button>
              ))}
            </>
          ) : open === 'effort' ? (
            <>
              <div className="prompt-bar__effort-head">
                <span className="prompt-bar__effort-title">{effortLabel}</span>
                <span className="prompt-bar__effort-level">{level}</span>
                <span className="prompt-bar__effort-help" title="Higher effort thinks longer before answering">
                  <HugeiconsIcon icon={HelpCircleIcon} size={14} strokeWidth={1.8} />
                </span>
              </div>
              <div className="prompt-bar__effort-ends">
                <span>Faster</span>
                <span>Smarter</span>
              </div>
              <div
                className="prompt-bar__effort-track"
                role="slider"
                tabIndex={0}
                aria-label="Effort"
                aria-valuemin={0}
                aria-valuemax={efforts.length - 1}
                aria-valuenow={effortIndex}
                aria-valuetext={level}
                style={{ '--pb-effort-x': stepAt(effortIndex), '--pb-effort-fill': fillAt(effortIndex) }}
                onPointerDown={e => {
                  if (e.button !== 0) return;
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {}
                  e.currentTarget.focus({ preventScroll: true });
                  effortFromPointer(e);
                }}
                onPointerMove={e => {
                  if (e.buttons & 1) effortFromPointer(e);
                }}
                onKeyDown={onEffortKey}
              >
                <span className="prompt-bar__effort-fill" />
                {efforts.map((label, i) => (
                  <i key={label} className="prompt-bar__effort-dot" style={{ left: stepAt(i) }} />
                ))}
                <span className="prompt-bar__effort-thumb" />
              </div>
            </>
          ) : (
            <>
              <span ref={glowRef} className="prompt-bar__glow" aria-hidden="true" />
              {list.map((row, i) => (
                <Button
                  key={row.key}
                  ref={el => {
                    rowRefs.current[i] = el;
                  }}
                  type="button"
                  size="sm"
                  variant="ghost"
                  role="option"
                  aria-selected={i === cursor}
                  className="prompt-bar__row"
                  onMouseDown={e => e.preventDefault()}
                  onPointerEnter={() => setActive(i)}
                  onClick={() => pick(row)}
                >
                  {open === 'at' ? <span className="prompt-bar__row-icon">{renderIcon(row.icon, 15)}</span> : null}
                  <span className="prompt-bar__row-name">{row.name}</span>
                  {row.description ? <span className="prompt-bar__row-desc">{row.description}</span> : null}
                  {open === 'model' ? (
                    <>
                      <span className="prompt-bar__row-tag">{row.tag}</span>
                      <span className="prompt-bar__row-check" data-on={row.key === selectedModel?.key ? '' : undefined}>
                        <HugeiconsIcon icon={Tick02Icon} size={13} strokeWidth={2.5} />
                      </span>
                    </>
                  ) : null}
                </Button>
              ))}
              {list.length === 0 ? <div className="prompt-bar__empty">No matches for “{query}”</div> : null}
            </>
          )}
        </div>
      ) : null}

      <div
        className="prompt-bar__field"
        role="presentation"
        data-max={maxed ? '' : undefined}
        onPointerDown={e => {
          if (e.target === e.currentTarget || e.target === inputRef.current) closeMenus();
        }}
        onClick={focusInput}
      >
        <canvas ref={sparkRef} className="prompt-bar__sparks" aria-hidden="true" />
        {attachments.length > 0 ? (
          <AttachmentStrip
            files={attachments}
            onRemove={path => {
              setAttachments(current => current.filter(file => file.path !== path));
              focusInput();
            }}
          />
        ) : null}

        <div
          ref={inputRef}
          className="prompt-bar__input prompt-bar__editor"
          role="textbox"
          contentEditable={!disabled}
          suppressContentEditableWarning
          tabIndex={disabled ? -1 : 0}
          aria-label={ariaLabel}
          aria-multiline="true"
          aria-disabled={disabled || undefined}
          data-placeholder={listening ? 'Listening…' : placeholder}
          data-empty={draft.length === 0 ? 'true' : 'false'}
          data-web-link={hasWebLinks ? 'true' : undefined}
          onBeforeInput={e => {
            recordUserEdit(e.nativeEvent.inputType);
          }}
          onInput={() => {
            const editor = inputRef.current;
            if (!editor) return;
            const next = normalizeEditorValue(editorText(editor));
            if (next.length === 0) clearEditor(editor);
            setDraft(next);
            typing.current.energy = Math.min(1.6, typing.current.energy + 0.22);
            typing.current.strokes = Math.min(4, typing.current.strokes + 1);
            setDismissed(false);
            closeMenus();
            setActive(0);
          }}
          onPaste={e => {
            const text = e.clipboardData.getData('text/plain');
            if (!text) return;
            e.preventDefault();
            insertPlainText(text);
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
            const editor = inputRef.current;
            if (!editor) return;
            const next = normalizeEditorValue(editorText(editor));
            setDraft(next);
            if (next.length === 0) clearEditor(editor);
            else renderEditorContent(editor, next);
          }}
          onKeyDown={onKeyDown}
        />

        <div className="prompt-bar__bar">
          <Button
            type="button"
            className="prompt-bar__tool"
            size="icon"
            variant="ghost"
            aria-label={addLabel}
            aria-expanded={plusOpen}
            data-on={plusOpen ? '' : undefined}
            disabled={disabled}
            onMouseDown={e => e.preventDefault()}
            onClick={() => {
              setModelOpen(false);
              setEffortOpen(false);
              setAccessOpen(false);
              setActive(0);
              setPlusOpen(v => !v);
              focusInput();
            }}
          >
            <HugeiconsIcon icon={PlusSignIcon} size={16} strokeWidth={2} />
          </Button>
          {accessModes.length > 0 ? (
            <Button
              type="button"
              className="prompt-bar__pick prompt-bar__access"
              size="sm"
              variant="ghost"
              aria-label={accessModeLabel}
              aria-expanded={accessOpen}
              data-on={accessOpen ? '' : undefined}
              data-full={selectedAccessMode?.key === 'full' ? '' : undefined}
              disabled={disabled}
              onMouseDown={e => e.preventDefault()}
              onClick={() => {
                setPlusOpen(false);
                setModelOpen(false);
                setEffortOpen(false);
                setActive(Math.max(0, accessModes.indexOf(selectedAccessMode)));
                setAccessOpen(v => !v);
                focusInput();
              }}
            >
              <HugeiconsIcon
                icon={selectedAccessMode?.warning ? ShieldAlertIcon : Shield01Icon}
                size={14}
                strokeWidth={2}
              />
              <span>{selectedAccessMode?.name ?? accessModeLabel}</span>
              <HugeiconsIcon icon={ArrowDown01Icon} size={12} strokeWidth={2.4} />
            </Button>
          ) : null}
          <span className="prompt-bar__spacer" />
          {models.length > 0 ? (
            <Button
              type="button"
              className="prompt-bar__pick"
              size="sm"
              variant="ghost"
              aria-label={modelsLabel}
              aria-expanded={modelOpen}
              data-on={modelOpen ? '' : undefined}
              disabled={disabled}
              onMouseDown={e => e.preventDefault()}
              onClick={() => {
                setPlusOpen(false);
                setEffortOpen(false);
                setAccessOpen(false);
                setActive(Math.max(0, models.indexOf(selectedModel)));
                setModelOpen(v => !v);
                focusInput();
              }}
            >
              <span>{selectedModel.name}</span>
              <HugeiconsIcon icon={ArrowDown01Icon} size={12} strokeWidth={2.4} />
            </Button>
          ) : null}
          {efforts.length > 0 ? (
            <Button
              type="button"
              className="prompt-bar__pick"
              size="sm"
              variant="ghost"
              aria-label={effortLabel}
              aria-expanded={effortOpen}
              data-on={effortOpen ? '' : undefined}
              data-max={maxed ? '' : undefined}
              disabled={disabled}
              onMouseDown={e => e.preventDefault()}
              onClick={() => {
                setPlusOpen(false);
                setModelOpen(false);
                setAccessOpen(false);
                setEffortOpen(v => !v);
                focusInput();
              }}
            >
              <HugeiconsIcon icon={SparklesIcon} size={13} strokeWidth={2} />
              <span>{level}</span>
            </Button>
          ) : null}
          {onDictate ? (
            <Button
              type="button"
              className="prompt-bar__tool"
              size="icon"
              variant="ghost"
              aria-label={listening ? 'Stop dictation' : 'Dictate'}
              aria-pressed={listening}
              data-on={listening ? '' : undefined}
              onMouseDown={e => e.preventDefault()}
              onClick={toggleListen}
            >
              {listening ? (
                <span className="prompt-bar__eq" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              ) : (
                <HugeiconsIcon icon={Mic01Icon} size={15} strokeWidth={2} />
              )}
            </Button>
          ) : null}
          <Button
            type="button"
            className="prompt-bar__send"
            size="icon"
            variant="primary"
            disabled={!armed}
            aria-label={busy ? stopLabel : sendLabel}
            data-armed={armed ? '' : undefined}
            data-pressed={pressed ? '' : undefined}
            onMouseDown={e => e.preventDefault()}
            onPointerDown={down}
            onPointerUp={up}
            onPointerCancel={up}
            onPointerLeave={up}
            onClick={() => {
              if (busy) latest.current.onStop?.();
              else send();
            }}
          >
            <SendGlyph busy={busy} morphDuration={morphDuration} squash={squash} tilt={tilt} />
          </Button>
        </div>
      </div>
    </div>
  );
}

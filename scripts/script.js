// setup
import {BASE_WIDTH, BASE_HEIGHT, FRAME_RATE} from "./config.js";
import * as Imported from "./definitions.js";
import { apiWrapper } from "./mailman.js";

const gameCanvas = document.createElement('canvas');
gameCanvas.width = BASE_WIDTH;
gameCanvas.height = BASE_HEIGHT;
const ctx = gameCanvas.getContext('2d');
ctx.imageSmoothingEnabled = false;
document.body.style.cssText = "margin:0;overflow:hidden;background:#000";
document.body.appendChild(gameCanvas);

function resizeCanvas() {
  const scale = Math.min(window.innerWidth / BASE_WIDTH, window.innerHeight / BASE_HEIGHT);
  Object.assign(gameCanvas.style, {
    width: `${BASE_WIDTH * scale}px`,
    height: `${BASE_HEIGHT * scale}px`,
    position: 'absolute',
    left: `${(window.innerWidth - BASE_WIDTH * scale)/2}px`,
    top: `${(window.innerHeight - BASE_HEIGHT * scale)/2}px`
  });
}
window.addEventListener('resize', resizeCanvas);
resizeCanvas();

// state

export const api = {
    variableNames: [],
    variableValues: [],
    runFESScript: runFESScript,
    images: [],
    gameCanvas: gameCanvas,
    fadeMath: fadeMath(),
    activeFades: [],
    activeMoves: [],
    operators: {},
    activeThreads: {},        // { threadId: { variableNames: [], variableValues: [], images: [] } }
    currentThreadId: null,    // null for main thread, or threadId for thread execution
}
apiWrapper.api = api;

// Helper to get the current scope (thread-local or global)
function getCurrentScope(api) {
    if (api.currentThreadId !== null && api.activeThreads[api.currentThreadId]) {
        return api.activeThreads[api.currentThreadId];
    }
    return {
        variableNames: api.variableNames,
        variableValues: api.variableValues,
        images: api.images
    };
}

// helper utilities exposed on the API for reuse by definitions and other modules
api.helpers = {
    parseCoord(raw, axis, imgW, imgH) {
        const s = String(raw).trim();
        // numeric literal
        const n = Number(s);
        if (!isNaN(n)) return n;
        // try to resolve as a variable name
        const scope = getCurrentScope(api);
        const idx = scope.variableNames.indexOf(s);
        if (idx !== -1) {
            const val = scope.variableValues[idx];
            const num = Number(val);
            if (!isNaN(num)) return num;
        }
        // If in thread and not found, check global
        if (api.currentThreadId !== null && api.activeThreads[api.currentThreadId]) {
            const globalIdx = api.variableNames.indexOf(s);
            if (globalIdx !== -1) {
                const val = api.variableValues[globalIdx];
                const num = Number(val);
                if (!isNaN(num)) return num;
            }
        }
        const clean = s.replace(/\s+/g, '').toLowerCase();
        const match = clean.match(/^(top|bottom|left|right)([+-]\d+)?$/);
        if (!match) {
            console.warn(`[FES] Unrecognized coord expression '${raw}' (axis=${axis}), defaulting to 0`);
            return 0;
        }
        const edge = match[1];
        const offset = match[2] ? Number(match[2]) : 0;
        const canvas = api.gameCanvas;
        if (axis === 'y') {
            if (edge === 'bottom') {
                const base = (canvas.height / 2) - (imgH / 2);
                return base + offset;
            } else { // top
                const base = - (canvas.height / 2) + (imgH / 2);
                return base + offset;
            }
        } else {
            if (edge === 'right') {
                const base = (canvas.width / 2) - (imgW / 2);
                return base + offset;
            } else { // left
                const base = - (canvas.width / 2) + (imgW / 2);
                return base + offset;
            }
        }
    },
    centerToTopLeft(cx, cy, imgW, imgH) {
        const centerX = api.gameCanvas.width / 2;
        const centerY = api.gameCanvas.height / 2;
        return {
            x: Math.round(centerX + cx - (imgW / 2)),
            y: Math.round(centerY + cy - (imgH / 2))
        };
    },
    getImageEntry(file) {
        return api.images.find(img => img.file === file);
    },
    writeOffscreen(entry, imageData) {
        if (!entry || !entry.offCtx) return;
        if (!entry.rgbData || entry.rgbData.data.length !== imageData.data.length) {
            entry.rgbData = entry.offCtx.createImageData(entry.off.width, entry.off.height);
        }
        entry.rgbData.data.set(imageData.data);
        entry.offCtx.putImageData(entry.rgbData, 0, 0);
    },
    addFade(entry, type, duration, mode) {
        if (!entry) return;
        api.activeFades.push({
            entry,
            mode,
            duration: parseInt(duration, 10),
            startTime: performance.now(),
            type
        });
    },
    easing(type, t) {
        // t should be 0..1
        const tt = Math.max(0, Math.min(1, t));
        if (type === 'smooth') {
            // cubic ease-in-out
            return tt < 0.5 ? 4 * tt * tt * tt : 1 - Math.pow(-2 * tt + 2, 3) / 2;
        }
        // linear by default
        return tt;
    }
};

// Built-in operator implementations (evaluated inline in expressions)
api.operators.random = function(min, max) {
    const a = Number(min);
    const b = Number(max);
    if (isNaN(a) || isNaN(b)) return 0;
    return Math.floor(Math.random() * (b - a + 1)) + a;
};

// Arithmetic operators in bracket notation: +[a,b], -[a,b], *[a,b], /[a,b]
api.operators['+'] = function(a, b) {
    return Number(a) + Number(b);
};
api.operators['-'] = function(a, b) {
    return Number(a) - Number(b);
};
api.operators['*'] = function(a, b) {
    return Number(a) * Number(b);
};
api.operators['/'] = function(a, b) {
    const divisor = Number(b);
    if (divisor === 0) {
        console.warn('[FES] Division by zero');
        return 0;
    }
    return Number(a) / divisor;
};

// game loop territory

let lastFrame = performance.now();
const frameDuration = 1000 / FRAME_RATE;

function gameLoop(now = performance.now()) {
    const delta = now - lastFrame
    if (delta >= frameDuration) {
        lastFrame = now - (delta % frameDuration);
        updateFades();
        updateMoves();
        renderAll();
    }
    requestAnimationFrame(gameLoop);
}

function updateFades() {
    const api = apiWrapper.api;
    const now = performance.now();
    api.activeFades = api.activeFades.filter(fade => {
        const elapsed = now - fade.startTime;
        const t = Math.min(elapsed / fade.duration, 1)
        let brightness;
        if (fade.type === "in") {
            brightness = Math.floor(api.fadeMath.snesCurve(t) * 15);
        } else {
            brightness = Math.floor(api.fadeMath.snesCurve(1 - t) * 15);
        }
        // use the preserved original image pixels as the source for fades so alpha fades work
        const src = fade.entry.originalData || fade.entry.rgbData;
        api.fadeMath.applyFade(src, fade.entry.buffer, brightness, fade.mode);
        fade.entry.offCtx.putImageData(fade.entry.buffer, 0, 0);
        return t < 1;
    })
}

function updateMoves() {
    const api = apiWrapper.api;
    const now = performance.now();
    api.activeMoves = api.activeMoves.filter(move => {
        const elapsed = now - move.startTime;
        const t = Math.min(elapsed / move.duration, 1);
        const eased = api.helpers.easing(move.type, t);
        const newX = Math.round(move.startX + (move.targetX - move.startX) * eased);
        const newY = Math.round(move.startY + (move.targetY - move.startY) * eased);
        move.entry.x = newX;
        move.entry.y = newY;
        return t < 1;
    });
}

function renderAll() {
    const api = apiWrapper.api;
    const ctx = api.gameCanvas.getContext('2d');
    ctx.clearRect(0, 0, api.gameCanvas.width, api.gameCanvas.height);
    // Render global images
    for (const entry of api.images) {
        ctx.drawImage(entry.off, entry.x, entry.y);
    }
    // Render thread-local images
    for (const threadId in api.activeThreads) {
        for (const entry of api.activeThreads[threadId].images) {
            ctx.drawImage(entry.off, entry.x, entry.y);
        }
    }
}

requestAnimationFrame(gameLoop);

// functions

function fadeMath() {
    function snesCurve(t) {
        return t; //Math.pow(t, 3);
    }
    function applyFade(srcData, buffer, brightnessLevel, mode = "black") {
        if (!["black", "white", "alpha"].includes(mode)) {
            throw new Error(`[FES] fadeMath.applyFade: invalid mode '${mode}' (expected 'black', 'white', or 'alpha')`);
        }
        const src = srcData.data;
        const dst = buffer.data;
        brightnessLevel = Math.max(0, Math.min(15, brightnessLevel));
        if ((mode === "alpha" && brightnessLevel === 15) ||
            (mode !== "alpha" && ((mode === "black" && brightnessLevel === 15) ||
                                  (mode === "white" && brightnessLevel === 0)))) {
            dst.set(src);
            return;
        }
        for (let p = 0; p < src.length; p += 4) {
            let r5 = Math.floor(src[p] * 31 / 255);
            let g5 = Math.floor(src[p + 1] * 31 / 255);
            let b5 = Math.floor(src[p + 2] * 31 / 255);
            let a5 = Math.floor(src[p + 3] * 31 / 255);
            if (mode === "black") {
                r5 = Math.floor((r5 * brightnessLevel) / 15);
                g5 = Math.floor((g5 * brightnessLevel) / 15);
                b5 = Math.floor((b5 * brightnessLevel) / 15);
            } else if (mode === "white") {
                r5 = 31 - Math.floor((31 - r5) * brightnessLevel / 15);
                g5 = 31 - Math.floor((31 - g5) * brightnessLevel / 15);
                b5 = 31 - Math.floor((31 - b5) * brightnessLevel / 15);
            } else if (mode === "alpha") {
                a5 = Math.floor((a5 * brightnessLevel) / 15);
            }
            dst[p]     = (r5 << 3) | (r5 >> 2);
            dst[p + 1] = (g5 << 3) | (g5 >> 2);
            dst[p + 2] = (b5 << 3) | (b5 >> 2);
            dst[p + 3] = (a5 << 3) | (a5 >> 2);
        }
    }
    return {
        snesCurve,
        applyFade
    };
}

async function txtSplitter(filePath) {
    try {
        const response = await fetch(filePath);
        const text = await response.text();
        const lines = text.split('\r\n');
        return lines;
    } catch (err) {
        console.error(`Error reading the file: ${err.message}`);
    }
}

// Tokenize top-level commas (ignoring commas inside operator[])
function splitTopLevelArgs(argStr) {
    const parts = [];
    let cur = '';
    let depth = 0;
    for (let i = 0; i < argStr.length; i++) {
        const ch = argStr[i];
        if (ch === '[') depth++;
        else if (ch === ']') depth = Math.max(0, depth - 1);
        if (ch === ',' && depth === 0) {
            parts.push(cur.trim());
            cur = '';
        } else {
            cur += ch;
        }
    }
    if (cur.trim() !== '') parts.push(cur.trim());
    return parts;
}

// Evaluate a simple value token: number, quoted string, variable, or operator[] call
function evalValueToken(token, api) {
    if (typeof token !== 'string') return token;
    const s = token.trim();
    // quoted string
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        return s.slice(1, -1);
    }
    // number literal
    if (!isNaN(s)) return Number(s);
    // operator[] call (e.g., random[1,2] or -[a, b] or +[x, y])
    const opMatch = s.match(/^([-+*/]|[a-zA-Z][a-zA-Z0-9_$]*)\[(.*)]$/);
    if (opMatch) {
        const name = opMatch[1];
        const inner = opMatch[2];
        const rawArgs = splitTopLevelArgs(inner).map(a => a.trim());
        const evaluatedArgs = rawArgs.map(a => {
            // recursively evaluate each arg (allows nested operator[])
            return evalValueToken(a, api);
        });
        // call Imported[name] if it exists and return the result synchronously
        if (typeof Imported[name] === 'function') {
            // pass string joined by comma (most defs expect a string arg)
            try {
                const argStr = evaluatedArgs.join(', ');
                const res = Imported[name](argStr);
                return res;
            } catch (e) {
                console.error(`[FES] Error calling operator ${name}:`, e);
                return 0;
            }
        } else if (api && api.operators && typeof api.operators[name] === 'function') {
            try {
                return api.operators[name](...evaluatedArgs);
            } catch (e) {
                console.error(`[FES] Error calling operator ${name} from api.operators:`, e);
                return 0;
            }
        } else {
            console.warn(`[FES] Unknown operator: ${name}`);
            return 0;
        }
    }
    // variable lookup - check thread scope first, then global
    const scope = getCurrentScope(api);
    const idx = scope.variableNames.indexOf(s);
    if (idx !== -1) return scope.variableValues[idx];
    // If in thread and not found in thread scope, check global scope
    if (api.currentThreadId !== null && api.activeThreads[api.currentThreadId]) {
        const globalIdx = api.variableNames.indexOf(s);
        if (globalIdx !== -1) return api.variableValues[globalIdx];
    }
    // bareword (could be left/right/top/bottom), return as-is (let parseCoord interpret it)
    return s;
}

// Evaluate an arithmetic expression supporting chained + and - and unary -
function evalArithmeticExpression(expr, api) {
    // tokenize: match operator[] tokens, numbers, names, +, -
    const tokens = [];
    let i = 0;
    while (i < expr.length) {
        const ch = expr[i];
        if (ch === ' ' || ch === '\t') { i++; continue; }
        // Check for operator[] syntax: +[], -[], *[], /[] or named operators like random[]
        const opMatch = expr.slice(i).match(/^([-+*/]|[a-zA-Z][a-zA-Z0-9_$]*)\[/);
        if (opMatch) {
            const name = opMatch[1];
            let j = i + name.length + 1;
            let depth = 1;
            while (j < expr.length && depth > 0) {
                if (expr[j] === '[') depth++;
                else if (expr[j] === ']') depth--;
                j++;
            }
            const token = expr.slice(i, j);
            tokens.push(token);
            i = j;
            continue;
        } else if (ch === '+' || ch === '-') {
            // Binary operator (not followed by [])
            tokens.push(ch);
            i++; continue;
        }
        // number or bareword
        const m = expr.slice(i).match(/^[^+\-\s\[\]]+/);
        if (m) {
            tokens.push(m[0]);
            i += m[0].length;
            continue;
        }
        // fallback
        i++;
    }
    
    // evaluate left-to-right
    let acc = null;
    let expectOp = false;
    let pendingOp = null;
    for (let k = 0; k < tokens.length; k++) {
        const tk = tokens[k];
        if (tk === '+' || tk === '-') {
            pendingOp = tk; expectOp = false; continue;
        }
        // value token (may be preceded by unary - if previous token was start or operator and token is '-')
        let val = null;
        if (typeof tk === 'string' && tk.startsWith('-') && tk.length > 1 && !tk.match(/^[^0-9]/)) {
            // negative number literal like -500
            val = Number(tk);
        } else if (tk === '-' ) {
            // should not happen here; handled above
            continue;
        } else {
            val = evalValueToken(tk, api);
        }
        if (typeof val === 'string' && !isNaN(val)) val = Number(val);
        // Handle unary minus at the start or after an operator
        if (pendingOp === '-' && acc === null) {
            acc = -Number(val);
            pendingOp = null;
        } else if (acc === null) { 
            acc = val; 
        } else {
            if (pendingOp === '+') acc = Number(acc) + Number(val);
            else if (pendingOp === '-') acc = Number(acc) - Number(val);
            else {
                // if no pending op, treat as concatenation? fallback to val
                acc = val;
            }
            pendingOp = null;
        }
    }
    const result = acc === null ? 0 : acc;
    // Debug: log result
    return result;
}

// Evaluate boolean expression in angle brackets. Supports =, ==, &&, || with && precedence
function evalBooleanExpression(expr, api) {
    // split by ||
    const orParts = expr.split(/\|\|/).map(s => s.trim());
    for (const orPart of orParts) {
        // split by &&
        const andParts = orPart.split(/&&/).map(s => s.trim());
        let andResult = true;
        for (const part of andParts) {
            // comparison: find '=' or '=='
            const m = part.match(/^(.+?)\s*(==|=)\s*(.+)$/);
            if (!m) {
                // treat standalone token as truthy check
                const v = evalArithmeticExpression(part, api);
                andResult = andResult && Boolean(v);
            } else {
                const leftRaw = m[1].trim();
                const op = m[2];
                const rightRaw = m[3].trim();
                const leftVal = (leftRaw.match(/^([a-zA-Z][a-zA-Z0-9_$]*)\[.*\]$/) || leftRaw.match(/^[^\"]+$/)) ? evalArithmeticExpression(leftRaw, api) : evalValueToken(leftRaw, api);
                const rightVal = (rightRaw.match(/^([a-zA-Z][a-zA-Z0-9_$]*)\[.*\]$/) || rightRaw.match(/^[^\"]+$/)) ? evalArithmeticExpression(rightRaw, api) : evalValueToken(rightRaw, api);
                if (typeof leftVal === 'number' && typeof rightVal === 'number') {
                    andResult = andResult && (leftVal === rightVal);
                } else {
                    andResult = andResult && (String(leftVal) === String(rightVal));
                }
            }
            if (!andResult) break; // short-circuit
        }
        if (andResult) return true;
    }
    return false;
}

// Execute a list of lines (supports blocks for while/if/thread)
async function executeLines(lines, threadIdOverride = null) {
    // Create a deep copy to prevent any shared reference issues between concurrent threads
    const linesCopy = lines.map(l => l !== null && l !== undefined ? String(l) : l);
    const api = apiWrapper.api;
    // Use passed threadId or fall back to global one
    const originalThreadId = threadIdOverride !== null ? threadIdOverride : api.currentThreadId;
    
    // Temporarily set the thread context for this execution
    const prevThreadId = api.currentThreadId;
    if (threadIdOverride !== null) {
        api.currentThreadId = threadIdOverride;
    }
    
    try {
    for (let i = 0; i < linesCopy.length; i++) {
        let line = linesCopy[i];
        if (!line) continue;
        if (!line.trim() || line.trim().startsWith('//')) continue;
        line = line.trim();

        // block: while<cond>{ ... }  (allow optional space: while <cond> { )
        if (line.match(/^while\s*</)) {
            const condMatch = line.match(/^while\s*<([^>]*)>\s*\{\s*$/);
            if (!condMatch) { console.error('[FES] Malformed while:', line); continue; }
            const cond = condMatch[1];
            // collect block
            const block = [];
            let depth = 1;
            i++;
            while (i < linesCopy.length && depth > 0) {
                const l = linesCopy[i];
                if (l.includes('{')) depth += (l.match(/\{/g) || []).length;
                if (l.includes('}')) depth -= (l.match(/\}/g) || []).length;
                if (depth > 0) block.push(String(l));
                i++;
            }
            // execute while
            let iterations = 0;
            while (evalBooleanExpression(cond, api)) {
                iterations++;
                await executeLines(block.slice(), threadIdOverride); // Pass threadId to nested executeLines
            }
            i--; // adjust because outer loop will increment
            continue;
        }

        // thread{ ... }  (allow optional space: thread { )
        if (line.match(/^thread\s*\{/)) {
            // collect block
            const block = [];
            let depth = 1;
            i++;
            while (i < linesCopy.length && depth > 0) {
                const l = linesCopy[i];
                if (l.includes('{')) depth += (l.match(/\{/g) || []).length;
                if (l.includes('}')) depth -= (l.match(/\}/g) || []).length;
                if (depth > 0) block.push(String(l)); // Create a new string to avoid any shared references
                i++;
            }
            // Create thread context with isolated variables and images
            const threadId = `thread_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
            api.activeThreads[threadId] = {
                variableNames: [],
                variableValues: [],
                images: [],
                isExecuting: true  // Track if thread is still executing
            };
            // Capture block in closure to ensure this specific block is used
            const capturedBlock = block.slice(); // Create a copy of the block array
            // run async but do not await
            (async () => {
                try {
                    // Pass threadId to executeLines so it persists even if await yields control
                    await executeLines(capturedBlock, threadId);
                } finally {
                    // Mark thread as no longer executing, but don't delete it yet
                    // Images will persist until explicitly deleted
                    if (api.activeThreads[threadId]) {
                        api.activeThreads[threadId].isExecuting = false;
                    }
                }
            })();
            i--; continue;
        }

        // if/else if/else chain
        if (line.match(/^if\s*</)) {
            // collect first block
            const branches = [];
            const im = line.match(/^if\s*<([^>]*)>\s*\{\s*$/);
            if (!im) { console.error('[FES] Malformed if:', line); continue; }
            let currentCond = im[1];
            let currentBlock = [];
            let depth = 1;
            i++;
            while (i < linesCopy.length && depth > 0) {
                const l = linesCopy[i];
                if (l.includes('{')) depth += (l.match(/\{/g) || []).length;
                if (l.includes('}')) depth -= (l.match(/\}/g) || []).length;
                if (depth > 0) currentBlock.push(String(l));
                i++;
            }
            branches.push({ cond: currentCond, block: currentBlock.slice() });
            // look ahead for else if / else
            while (i < linesCopy.length) {
                const next = linesCopy[i] ? linesCopy[i].trim() : '';
                if (next.match(/^else\s+if\s*</)) {
                    const cm = next.match(/^else\s+if\s*<([^>]*)>\s*\{\s*$/);
                    if (!cm) { console.error('[FES] Malformed else if:', next); break; }
                    const cond2 = cm[1];
                    let block2 = [];
                    let depth2 = 1; i++;
                    while (i < linesCopy.length && depth2 > 0) {
                        const l = linesCopy[i];
                        if (l.includes('{')) depth2 += (l.match(/\{/g) || []).length;
                        if (l.includes('}')) depth2 -= (l.match(/\}/g) || []).length;
                        if (depth2 > 0) block2.push(String(l));
                        i++;
                    }
                    branches.push({ cond: cond2, block: block2.slice() });
                } else if (next.startsWith('else')) {
                    const cm = next.match(/^else\s*\{\s*$/);
                    if (!cm) break;
                    let block3 = [];
                    let depth3 = 1; i++;
                    while (i < linesCopy.length && depth3 > 0) {
                        const l = linesCopy[i];
                        if (l.includes('{')) depth3 += (l.match(/\{/g) || []).length;
                        if (l.includes('}')) depth3 -= (l.match(/\}/g) || []).length;
                        if (depth3 > 0) block3.push(String(l));
                        i++;
                    }
                    branches.push({ cond: null, block: block3.slice() });
                } else break;
            }
            // evaluate branches
            let executed = false;
            for (const b of branches) {
                if (b.cond === null) { 
                    await executeLines(b.block, threadIdOverride); executed = true; break; 
                }
                const condResult = evalBooleanExpression(b.cond, api);
                if (condResult) { 
                    await executeLines(b.block, threadIdOverride); executed = true; break; 
                }
            }
            i--; continue;
        }

        // Standard function/command line: func(args)
        const funcMatch = line.match(/^([a-zA-Z][a-zA-Z0-9_$]*)\((.*)\)$/);
        if (!funcMatch) {
            console.error('[FES] Incorrect format:', line);
            continue;
        }
        const funcName = funcMatch[1];
        // split args by top-level commas
        const rawArgStr = funcMatch[2];
        const argParts = splitTopLevelArgs(rawArgStr);
        
        

        // Special-case let/const so the variable name is NOT evaluated as an expression
        if (funcName === 'let' || funcName === 'const') {
            try {
                if (argParts.length !== 2) {
                    console.error(`[FES] ${funcName} requires exactly 2 arguments:`, line);
                } else {
                    const varNameRaw = argParts[0].trim();
                    // variable name must not be a quoted string
                    if ((varNameRaw.startsWith('"') && varNameRaw.endsWith('"')) || (varNameRaw.startsWith("'") && varNameRaw.endsWith("'"))) {
                        console.error(`[FES] Variable name cannot be a string literal:`, line);
                    } else {
                        const varName = varNameRaw;
                        const valueRaw = argParts[1].trim();
                        // evaluate the RHS as an arithmetic expression (this will resolve operator[] etc)
                        let varValue = evalArithmeticExpression(valueRaw, api);
                        // if evaluation didn't produce a number, try literal/variable lookup
                        if (typeof varValue !== 'number' || isNaN(varValue)) {
                            // quoted
                            if ((valueRaw.startsWith('"') && valueRaw.endsWith('"')) || (valueRaw.startsWith("'") && valueRaw.endsWith("'"))) {
                                varValue = valueRaw.slice(1, -1);
                            } else {
                                const idx = api.variableNames.indexOf(valueRaw);
                                if (idx !== -1) varValue = api.variableValues[idx];
                                else varValue = valueRaw;
                            }
                        }
                        Imported[funcName + 'L'](`${varName}, ${varValue}`);
                    }
                }
            } catch (e) {
                console.error('[FES] Error executing line:', line, e);
            }
            continue;
        }

        // Process normal args for other functions
        const processedArgs = argParts.map(part => {
            const s = part.trim();
            // quoted string
            if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
            // numeric literal
            if (!isNaN(s)) return Number(s);
            // expression containing operator[] or +/-, or unary -, or variable
            // evaluate arithmetic expression in any case and return number/string
            const evaluated = evalArithmeticExpression(s, api);
            // if evaluation yields a number, return it
            if (typeof evaluated === 'number' && !isNaN(evaluated)) return evaluated;
            return s;
        });

        // finalize args string to pass into definitions — if single arg, pass that value, else pass joined string
        const argsToPass = processedArgs.length === 1 ? processedArgs[0] : processedArgs.join(', ');

        try {
            if (typeof Imported[funcName] === 'function') {
                // Ensure thread context is set before calling any pausable function
                if (threadIdOverride !== null) {
                    api.currentThreadId = threadIdOverride;
                }
                if (Imported[funcName].pause) {
                    await Imported[funcName](argsToPass);
                    // Restore thread context after pausable function
                    if (threadIdOverride !== null) {
                        api.currentThreadId = threadIdOverride;
                    }
                } else {
                    Imported[funcName](argsToPass);
                }
            } else {
                console.warn(`[FES] Unrecognized line:`, funcName);
            }
        } catch (e) {
            console.error('[FES] Error executing line:', line, e);
        }
    }
    } finally {
        // Restore the original threadId
        api.currentThreadId = prevThreadId;
    }
}

function runFESScript(path) {
    txtSplitter(path).then(async lines => {
        // normalize lines to split combined brace+keyword lines (e.g. "} else if <...>{")
        function normalizeLines(rawLines) {
            const out = [];
            for (let line of rawLines) {
                if (!line) { out.push(line); continue; }
                let rest = line;
                // split at any '}' that is followed by non-whitespace characters
                let matchIndex = -1;
                while ((matchIndex = rest.search(/}\s*(?=\S)/)) !== -1) {
                    const splitPos = matchIndex + 1; // include '}'
                    out.push(rest.slice(0, splitPos).trim());
                    rest = rest.slice(splitPos).trimStart();
                }
                if (rest.length > 0) out.push(rest);
                else if (matchIndex === -1) out.push(line);
            }
            return out;
        }

        const normalized = normalizeLines(lines);
        await executeLines(normalized);
    });
}
runFESScript('scripts/start.fes');
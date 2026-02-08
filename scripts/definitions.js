// setup

import {apiWrapper} from './mailman.js'

wait.pause = true;
waitForKeyPress.pause = true;
createImage.pause = true;

// General

export function log(args) { // e.g., log(Hello World!)
    try {
        if (typeof args === 'string' && args.includes(', ')) {
            const parts = args.split(', ').map(p => {
                if (!isNaN(p)) return Number(p);
                return p;
            });
            console.log('[FES]', ...parts);
        } else {
            console.log('[FES]', args);
        }
    } catch (e) {
        console.log('[FES]', args);
    }
}

export function warn(args) { // e.g., warn(Scary World!)
    console.warn('[FES]', args);
}

export function error(args) { // e.g., error(Goodbye World!)
    console.error('[FES]', args);
}

export function letL(args) { // e.g., let(favNum, 67)
    const parts = args.split(',');
    const variableName = parts[0].trim();
    const rawValue = parts.slice(1).join(',').trim();
    let value;
    if (rawValue === 'true') value = true;
    else if (rawValue === 'false') value = false;
    else if ((rawValue.startsWith('"') && rawValue.endsWith('"')) || (rawValue.startsWith("'") && rawValue.endsWith("'"))) {
        value = rawValue.slice(1, -1);
    } else if (!isNaN(rawValue) && rawValue !== '') {
        value = Number(rawValue);
    } else {
        // try to resolve as existing variable - use thread scope
        let scope = apiWrapper.api.currentThreadId !== null && apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId]
            ? apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId]
            : { variableNames: apiWrapper.api.variableNames, variableValues: apiWrapper.api.variableValues };
        const idx = scope.variableNames.indexOf(rawValue);
        if (idx !== -1) value = scope.variableValues[idx];
        else value = rawValue;
    }

    // Use thread scope if available
    let scope = apiWrapper.api.currentThreadId !== null && apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId]
        ? apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId]
        : { variableNames: apiWrapper.api.variableNames, variableValues: apiWrapper.api.variableValues };
    
    const foundVar = scope.variableNames.indexOf(variableName);
    if (foundVar !== -1) {
        scope.variableValues[foundVar] = value;
    } else {
        scope.variableNames.push(variableName);
        scope.variableValues.push(value);
    }
}

export function wait(args) { // e.g., wait(2000)
    return new Promise(resolve => setTimeout(() => {
        resolve();
    }, args));
}


export function waitForKeyPress(args) { // e.g., waitForKeyPress(Enter) or waitForKeyPress()
    return new Promise(resolve => {
        const onKeyPress = (event) => {
            if (args === "" || event.key === args) {
                document.removeEventListener('keydown', onKeyPress);
                resolve();
            }
        };
        document.addEventListener('keydown', onKeyPress);
    });
}

export function run(args) { // e.g., run(scripts/otherScript.fes)
    const script = String(args || '');
    const resolved = script.includes('/') ? script : `scripts/${script}`;
    try {
        apiWrapper.api.runFESScript(resolved);
    } catch (e) {
        console.error('[FES] Error running script:', args, e);
    }
}

// Audio

export function playSound(args) { // e.g., playSound(audio/song.wav)
    const audio = new Audio(args);
    audio.play();
}

export function stopSound(args) { // e.g., stopSound(audio/song.wav)
    const audio = new Audio(args);
    audio.pause();
    audio.currentTime = 0;
}

// Image

export function createImage(args) {
    return new Promise(resolve => {
        // Capture thread context NOW, before any async operations
        let targetImages = apiWrapper.api.images;
        const threadId = apiWrapper.api.currentThreadId;
        if (threadId !== null && apiWrapper.api.activeThreads[threadId]) {
            targetImages = apiWrapper.api.activeThreads[threadId].images;
        }
        
        
        const splitArgs = String(args).split(',').map(s => s.trim());
        const imgPath = splitArgs[0];
        // Keep raw x/y expressions (they may be numbers or expressions like "bottom-24")
        const rawX = typeof splitArgs[1] === 'undefined' ? '0' : splitArgs[1];
        const rawY = typeof splitArgs[2] === 'undefined' ? '0' : splitArgs[2];
        // FES passes unquoted booleans as strings (e.g., "true"), so coerce them here
        let startFaded = typeof splitArgs[3] === 'undefined' ? false : splitArgs[3]; // true (transparent) false (opaque), black/white don't work at the moment.
        if (startFaded === 'true') startFaded = true;
        else if (startFaded === 'false') startFaded = false;

        const img = new Image();
        img.src = imgPath;

        img.onload = () => {
            // create separate temp canvas to extract pixel data so the render canvas is never populated
            const temp = document.createElement('canvas');
            temp.width = img.width;
            temp.height = img.height;
            const tempCtx = temp.getContext('2d');
            tempCtx.drawImage(img, 0, 0);
            const fullData = tempCtx.getImageData(0, 0, img.width, img.height);

            const off = document.createElement('canvas');
            off.width = img.width;
            off.height = img.height;
            const offCtx = off.getContext('2d');

            // prepare buffer and rgbData
            const buffer = offCtx.createImageData(img.width, img.height);
            const rgbData = offCtx.createImageData(img.width, img.height);

            // fill rgbData according to startFaded
            if (startFaded === "black") {
                for (let i = 0; i < rgbData.data.length; i += 4) {
                    rgbData.data[i] = 0;
                    rgbData.data[i + 1] = 0;
                    rgbData.data[i + 2] = 0;
                    rgbData.data[i + 3] = 255;
                }
            } else if (startFaded === "white") {
                for (let i = 0; i < rgbData.data.length; i += 4) {
                    rgbData.data[i] = 255;
                    rgbData.data[i + 1] = 255;
                    rgbData.data[i + 2] = 255;
                    rgbData.data[i + 3] = 255;
                }
            } else if (startFaded === true) {
                // preserve original RGB but set alpha to 0
                rgbData.data.set(fullData.data);
                for (let i = 0; i < rgbData.data.length; i += 4) {
                    rgbData.data[i + 3] = 0;
                }
            } else { 
                // false: use real image fully
                rgbData.data.set(fullData.data);
            }

            // Use shared helpers for parsing and conversion so other functions can reuse the logic
            const xCenter = apiWrapper.api.helpers.parseCoord(rawX, 'x', img.width, img.height);
            const yCenter = apiWrapper.api.helpers.parseCoord(rawY, 'y', img.width, img.height);
            const topLeft = apiWrapper.api.helpers.centerToTopLeft(xCenter, yCenter, img.width, img.height);
            const adjustedX = topLeft.x;
            const adjustedY = topLeft.y

            const entry = {
                file: imgPath,
                img,
                // store top-left coordinates for drawing, derived from centered FES coords
                x: adjustedX,
                y: adjustedY,
                alpha: startFaded === true ? 0 : 1,
                // `originalData` is the immutable full image pixel data used as the source for fades
                originalData: fullData,
                rgbData,
                buffer,
                off,
                offCtx
            };

            // write the initial pixels into the render offscreen canvas immediately (via helper)
            apiWrapper.api.helpers.writeOffscreen(entry, entry.rgbData);

            // Add to the target images list (was captured at call time, not load time)
            targetImages.push(entry);

            // resolve now that the offscreen canvas contains the correct initial state
            resolve();
        };

        img.onerror = () => {
            console.error(`[FES] createImage: failed to load image ${imgPath}`);
            resolve();
        };
    });
}


export function fadeOutImage(args) {
    const [file, duration, mode] = String(args).split(',').map(s => s.trim());
    let images = apiWrapper.api.images;
    if (apiWrapper.api.currentThreadId !== null && apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId]) {
        images = apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId].images;
    }
    const entry = images.find(img => img.file === file);
    if (!entry) return console.warn(`[FES] fadeOutImage: image not found: ${file}`);

    apiWrapper.api.helpers.addFade(entry, 'out', duration, mode);
}

export function fadeInImage(args) {
    const [file, duration, mode] = String(args).split(',').map(s => s.trim());
    let images = apiWrapper.api.images;
    if (apiWrapper.api.currentThreadId !== null && apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId]) {
        images = apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId].images;
    }
    const entry = images.find(img => img.file === file);
    if (!entry) return console.warn(`[FES] fadeInImage: image not found: ${file}`);

    apiWrapper.api.helpers.addFade(entry, 'in', duration, mode);
}

export function moveImage(args) {
    // moveImage("path/to/image.png", x, y, type, ms)
    const parts = String(args).split(',').map(s => s.trim());
    const file = parts[0];
    const rawX = typeof parts[1] === 'undefined' ? '0' : parts[1];
    const rawY = typeof parts[2] === 'undefined' ? '0' : parts[2];
    const type = (typeof parts[3] === 'undefined' || parts[3] === '') ? 'linear' : parts[3];
    const ms = parts[4] || 0;
    
    let images = apiWrapper.api.images;
    const inThread = apiWrapper.api.currentThreadId !== null && apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId];
    let threadId = null;
    if (inThread) {
        images = apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId].images;
        threadId = apiWrapper.api.currentThreadId;
    }
    
    const entry = images.find(img => img.file === file);
    if (!entry) return console.warn(`[FES] moveImage: image not found: ${file}`);

    // remove any existing moves targeting this entry
    apiWrapper.api.activeMoves = apiWrapper.api.activeMoves.filter(m => m.entry !== entry);

    // compute target top-left using helpers (accepts edge expressions)
    const xCenter = apiWrapper.api.helpers.parseCoord(rawX, 'x', entry.img.width, entry.img.height);
    const yCenter = apiWrapper.api.helpers.parseCoord(rawY, 'y', entry.img.width, entry.img.height);
    const topLeft = apiWrapper.api.helpers.centerToTopLeft(xCenter, yCenter, entry.img.width, entry.img.height);
    const targetX = topLeft.x;
    const targetY = topLeft.y;

    const startX = entry.x;
    const startY = entry.y;
    const duration = parseInt(ms, 10) || 0;

    if (duration <= 0) {
        // instant move
        entry.x = targetX;
        entry.y = targetY;
        return;
    }

    apiWrapper.api.activeMoves.push({
        entry,
        startX,
        startY,
        targetX,
        targetY,
        startTime: performance.now(),
        duration,
        type
    });
}

export function deleteImage(args) {
    const file = String(args || '').trim();
    let images = apiWrapper.api.images;
    const inThread = apiWrapper.api.currentThreadId !== null && apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId];
    let threadId = null;
    if (inThread) {
        images = apiWrapper.api.activeThreads[apiWrapper.api.currentThreadId].images;
        threadId = apiWrapper.api.currentThreadId;
    }
    
    const idx = images.findIndex(img => img.file === file);
    if (idx === -1) return console.warn(`[FES] deleteImage: image not found: ${file} in ${threadId || 'GLOBAL'}`);

    const entry = images[idx];

    apiWrapper.api.activeFades = apiWrapper.api.activeFades.filter(f => f.entry !== entry);

    if (entry.off && entry.offCtx) {
        entry.offCtx.clearRect(0, 0, entry.off.width, entry.off.height);
    }

    images.splice(idx, 1);
    
    // Clean up thread if it has no more images and is not executing
    if (threadId && apiWrapper.api.activeThreads[threadId] && 
        apiWrapper.api.activeThreads[threadId].images.length === 0 &&
        !apiWrapper.api.activeThreads[threadId].isExecuting) {
        delete apiWrapper.api.activeThreads[threadId];
    }
}
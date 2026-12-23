import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { storage, flushPendingState } from '../utils/storage.js';
import { readStoredValue } from '../utils/storedValues.js';
const NO_EXTERNAL_COMMIT = Symbol('no external commit');

// --- 自定义 Hook：持久化 State ---
// 全局 pending 写入注册表，用于 beforeunload 刷新
if (typeof window !== 'undefined') {
    if (!window._pendingWrites) window._pendingWrites = {};
}

// === 逐 key 版本表：记录每个 app_* key 最后一次本地修改的时间戳 ===
// 同步合并时按 key 比版本（而非整包比时间戳），避免"改了 A 的设备覆盖了别人改的 B"
export const markKeyVersion = (key) => {
    storage.markKeyVersion(key);
};

if (typeof window !== 'undefined') {
    window._markKeyVersion = markKeyVersion; // 供 useStickyState 之外的直写点调用
}

export const useStickyState = (defaultValue, key) => {
    const [value, setValue] = useState(() => {
        try {
            const stickyValue = storage.getItem(key);
            return readStoredValue(stickyValue, defaultValue);
        } catch (e) {
            return defaultValue;
        }
    });
    const timerRef = useRef(null);
    const isFirstRender = useRef(true);
    const externallyCommitted = useRef(NO_EXTERNAL_COMMIT);

    useLayoutEffect(() => {
        if (isFirstRender.current) { isFirstRender.current = false; return; }
        const committed = externallyCommitted.current;
        externallyCommitted.current = NO_EXTERNAL_COMMIT;
        if (committed !== NO_EXTERNAL_COMMIT && Object.is(committed, value)) return;
        // Only the exact value just read from storage is an echo. A user edit
        // in the same render or immediately after a pull must enter the queue.
        if (timerRef.current) clearTimeout(timerRef.current);
        if (typeof window !== 'undefined') {
            window._pendingWrites[key] = value; // 注册 pending 写入
        }
        timerRef.current = setTimeout(() => {
            try {
                flushPendingState();
            } catch (error) {
                console.error(`Error setting key "${key}":`, error);
            }
        }, 300);
        return () => {
            clearTimeout(timerRef.current);
        };
    }, [key, value]);

    useEffect(() => () => { flushPendingState(); }, [key]);

    // 监听云端同步合并事件，从 storage 刷新 state 而无需 reload
    useEffect(() => {
        const handler = (event) => {
            if (event.type === '_durableDataCommitted' && !event.detail.includes(key)) return;
            clearTimeout(timerRef.current);
            delete window._pendingWrites[key];
            try {
                const fresh = storage.getItem(key);
                // A merged deletion must also reach React; otherwise an old
                // setting remains visible and may be written back later.
                const parsed = readStoredValue(fresh, defaultValue);
                externallyCommitted.current = parsed;
                setValue(parsed);
            } catch (e) {}
        };
        window.addEventListener('_syncDataMerged', handler);
        window.addEventListener('_durableDataCommitted', handler);
        return () => {
            window.removeEventListener('_syncDataMerged', handler);
            window.removeEventListener('_durableDataCommitted', handler);
        };
    }, [key]);

    return [value, setValue];
};


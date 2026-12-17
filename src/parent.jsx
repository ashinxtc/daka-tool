import { bookTitle, isReading, isReadToday, isActiveReading, readingMeter } from '../shared/reading.js';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import ReactDOM from 'react-dom/client';
import ParentClaims from './components/claims/ParentClaims';
import {CLAIMS_KEY,belongsToChild} from '../shared/gold-claims';
import './index.css';
import { updateSyncKeys, appendParentAction } from './utils/syncCoordinator';
import { readSyncVersion, syncMetadata, SyncRequestError, newSyncOperationId } from './utils/syncTransport';
import SyncConflictDialog from './components/common/SyncConflictDialog';
import { startVisibleSyncPoll } from './utils/visibleSyncPoll';
import {deviceAccess,parentFetch,securityUrl} from './utils/deviceAccess';
import { getDeviceFingerprint, getDevicePlatformInfo, mergeParentDevices, consolidateLegacyDevices, mergeLegacyParentAccess } from './utils/deviceFingerprint';

// 保证必须在 HTTPS 协议下运行，避免因 Origin 隔离导致 localStorage 丢失
if (typeof window !== 'undefined' && window.location.protocol === 'http:' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    window.location.replace('https://' + window.location.host + window.location.pathname + window.location.search + window.location.hash);
}

// 云端同步端点
import {SYNC_WORKER_URL,verificationPageUrl} from './constants/api';
const SYNC_URL = SYNC_WORKER_URL;
const parentProtocolKey = code => `parent_sync_protocol_v2:${code}`;
const parentPendingKey = code => `parent_pending_sync_v2:${code}`;
const parentTransport = code => ({fetchImpl:parentFetch,minProtocol:1});
const fetchParentCloud = async code => {
    const response=await parentFetch(`${SYNC_URL}?code=${encodeURIComponent(code)}`,{cache:'no-store'});
    const meta=syncMetadata(response);
    if(meta.protocol===2 && (response.ok||response.status===404))localStorage.setItem(parentProtocolKey(code),'2');
    else localStorage.removeItem(parentProtocolKey(code));
    return response;
};

// 辅助计算本地日期 key (YYYY-MM-DD)
const getLocalDateKey = (offsetDays = 0) => {
    const d = new Date();
    if (offsetDays !== 0) d.setDate(d.getDate() + offsetDays);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

import { getLevelInfo, getNextLevelInfo } from './utils/levels';

// 日期减去天数辅助函数
const dateKeySubtractDays = (dateStr, days) => {
    try {
        const d = new Date(dateStr);
        d.setDate(d.getDate() - days);
        return d.toISOString().split('T')[0];
    } catch (e) {
        return dateStr;
    }
};

// 任务打卡总人次统计（支持数组结构与老版数字结构）
const getTaskTotalSessions = (taskRecord) => {
    if (!taskRecord || typeof taskRecord !== 'object') return 0;
    return Object.values(taskRecord).reduce((sum, val) => sum + (Array.isArray(val) ? val.length : 1), 0);
};

// 任务类型判定辅助函数（与主程序 TaskDashboardTrack 保持一致）
const isHabitTask = (t) => !t ? false : (t.frequencyType === 'habit' || (!t.frequencyType && (!!t.isHabit || !!t.habitConfig?.isHabit)));
const isReadingTask = isReading;

// 完整财富计算（与主程序 calculateTotalGold 保持完全一致）
const calculateTotalGold = (cCheckins = {}, cWheelHistory = {}, child = '', cBuffs = {}, cTasks = {}) => {
    let total = 0;
    const childBuffs = cBuffs?.[child] || {};

    let childTasksList = [];
    if (Array.isArray(cTasks)) {
        childTasksList = cTasks.filter(t => t && (!t.assignedTo || t.assignedTo === child));
    } else if (cTasks && typeof cTasks === 'object') {
        childTasksList = Array.isArray(cTasks[child]) ? cTasks[child] : [];
    }

    childTasksList.forEach(task => {
        const record = cCheckins[child]?.[task.id] || {};
        const currentCount = Object.keys(record).length;
        
        Object.keys(record).forEach(date => {
            const val = record[date];
            // 多次打卡数组
            if (Array.isArray(val)) {
                val.forEach(entry => {
                    const t = entry.t || 0;
                    const histKey = t ? `${child}-TASK-${task.id}-${date}_${t}` : `${child}-TASK-${task.id}-${date}`;
                    if (cWheelHistory[histKey] || (isReadingTask(task) && histKey in cWheelHistory)) return;
                    let multiplier = 1;
                    const effectiveStart = childBuffs.investStart || (childBuffs.investExpire ? dateKeySubtractDays(childBuffs.investExpire, 30) : getLocalDateKey(0));
                    if (childBuffs.investMultiplier > 1 && childBuffs.investExpire && date <= childBuffs.investExpire && date >= effectiveStart) {
                        multiplier = childBuffs.investMultiplier;
                    }
                    total += (task.reward || 0) * multiplier;
                });
                return;
            }
            // 单次打卡
            const historyKey = `${child}-TASK-${task.id}-${date}`;
            if (cWheelHistory[historyKey] || (isReadingTask(task) && historyKey in cWheelHistory)) return;
            let multiplier = 1;
            const effectiveStart = childBuffs.investStart || (childBuffs.investExpire ? dateKeySubtractDays(childBuffs.investExpire, 30) : getLocalDateKey(0));
            if (childBuffs.investMultiplier > 1 && childBuffs.investExpire && date <= childBuffs.investExpire && date >= effectiveStart) {
                multiplier = childBuffs.investMultiplier;
            }
            total += (task.reward || 0) * multiplier;
        });

        const freq = task.frequencyType || 'count';
        if (freq === 'count' && currentCount >= (task.targetCount || 0)) total += (task.completedReward || 0);
        if ((freq === 'daily_must' || freq === 'weekly_optional') && task.earlyCompleted) total += (task.completedReward || 0);
    });

    Object.keys(cWheelHistory).forEach(key => {
        if (belongsToChild(key,child)) {
            total += (typeof cWheelHistory[key] === 'number' ? cWheelHistory[key] : 0);
        }
    });
    return Math.max(0, total);
};

// 完整经验计算（与主程序 currentXP 保持完全一致）
const calculateTotalXP = (child = '', cCheckins = {}, cTasks = {}, cWheelHistory = {}, cAchievements = {}, cXpHistory = {}) => {
    let xp = 0;
    
    // 1. 打卡经验: 10 XP/次
    const childCheckins = cCheckins[child] || {};
    const totalCheckinsCount = Object.values(childCheckins).reduce((sum, taskRecord) => {
        return sum + getTaskTotalSessions(taskRecord);
    }, 0);
    xp += totalCheckinsCount * 10;
    
    // 2. 财富经验: 1 XP/1 金元宝 (净收入，不扣除消费)
    let earnedGold = 0;
    let childTasksList = [];
    if (Array.isArray(cTasks)) {
        childTasksList = cTasks.filter(t => t && (!t.assignedTo || t.assignedTo === child));
    } else if (cTasks && typeof cTasks === 'object') {
        childTasksList = Array.isArray(cTasks[child]) ? cTasks[child] : [];
    }

    childTasksList.forEach(task => {
        const record = childCheckins[task.id] || {};
        const count = Object.keys(record).length;
        earnedGold += count * (task.reward || 0);
        const freq = task.frequencyType || 'count';
        if (freq === 'count' && count >= (task.targetCount || 0)) earnedGold += (task.completedReward || 0);
    });
    Object.keys(cWheelHistory).forEach(key => {
        // 排除转盘惩罚和商店消费，只计算正向收益转化为经验
        if (belongsToChild(key,child) && !key.includes('EVIL') && !key.includes('SHOP') && (cWheelHistory[key] > 0)) {
            earnedGold += cWheelHistory[key];
        }
    });
    xp += earnedGold; // 1 Gold = 1 XP
    
    // 3. 成就经验
    const childAch = cAchievements[child] || {};
    const badges = (typeof window !== 'undefined' && (window.AchievementSystem?.BADGES || window.BADGES)) || [];
    Object.keys(childAch).forEach(achId => {
        const badge = badges.find(b => b.id === achId);
        if (badge) {
            if (badge.rarity === 'common') xp += 50;
            else if (badge.rarity === 'rare') xp += 200;
            else if (badge.rarity === 'epic') xp += 800;
            else if (badge.rarity === 'legendary') xp += 3000;
        }
    });

    // 4. 纯经验类奇遇 (xpHistory)
    Object.keys(cXpHistory).forEach(key => {
        if (key.startsWith(`${child}-`)) {
            xp += (typeof cXpHistory[key] === 'number' ? cXpHistory[key] : 0);
        }
    });

    return Math.max(0, xp);
};

// 预设快捷评语与惩罚事由
const RED_PACKET_REASONS = [
    '期中/单元考试满分！',
    '今天主动分担家务！',
    '练琴非常专注自觉！',
    '按时高质完成作业！',
    '字迹工整获老师表扬！',
    '坚持早睡早起好习惯！'
];

const DEDUCT_REASONS = [
    '共同承担家庭支出/分担开销',
    '承担物品损坏维修赔偿',
    '违规超时使用手机/平板/电脑',
    '未按约定完成当日学业与任务',
    '房间书桌杂乱未按约定收拾',
    '违反家庭守则约定',
    '任性浪费食物或物品'
];

const EXTRA_WHEEL_REASONS = [
    '古诗背诵一次通关',
    '口算天天练全对',
    '自觉阅读超过1小时',
    '体育打卡跑步跳绳达标',
    '本周核心大关全勤奖励'
];

const EVIL_WHEEL_REASONS = [
    '超时看电视或沉迷游戏',
    '作业磨蹭拖延到深夜',
    '顶撞长辈或与同伴争吵',
    '房间书桌杂乱不收拾',
    '未完成承诺的约定事项'
];

const ORACLE_PRESETS = [
    '宝贝今天真棒，继续保持！—— 爸妈为你骄傲',
    '专心致志，方能成大器！—— 加油！',
    '今晚带你吃大餐犒劳！—— 爸爸',
    '劳逸结合，多喝水注意眼睛！—— 妈妈',
    '每一份努力都在静待花开！'
];

export const ParentApp = () => {
    // --- 认证与设备绑定状态 ---
    const [syncCode, setSyncCode] = useState(() => localStorage.getItem('parent_sync_code') || '');
    const [deviceId, setDeviceId] = useState(() => {
        let id = localStorage.getItem('parent_device_id');
        if (!id) {
            id = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
            localStorage.setItem('parent_device_id', id);
        }
        return id;
    });
    const [fingerprint] = useState(() => {
        const fp = getDeviceFingerprint();
        try { localStorage.setItem('parent_fingerprint', fp); } catch(e) {}
        return fp;
    });
    const [pairToken, setPairToken] = useState(() => localStorage.getItem('parent_pair_token') || '');
    const [operatorRole, setOperatorRole] = useState(() => localStorage.getItem('parent_role') || '爸爸');
    const [isBound, setIsBound] = useState(() => {
        if (typeof window !== 'undefined') {
            const params = new URLSearchParams(window.location.search);
            const hashParams = window.location.hash ? new URLSearchParams(window.location.hash.replace(/^#/, '')) : null;
            const code = params.get('code') || params.get('syncCode') || hashParams?.get('code') || hashParams?.get('syncCode');
            if (code) return true;
            if (localStorage.getItem('parent_is_bound') === 'true') return true;
            if (localStorage.getItem('parent_sync_code')) return true;
        }
        return false;
    });

    // 手动绑定表单状态
    const [authMode, setAuthMode] = useState('scan'); // 'scan' | 'manual'
    const [inputSyncCode, setInputSyncCode] = useState('');
    const [inputPassword, setInputPassword] = useState('');
    const [inputRole, setInputRole] = useState('爸爸');
    const [authLoading, setAuthLoading] = useState(false);
    const [authError, setAuthError] = useState('');

    // --- 数据状态 ---
    const [cloudData, setCloudData] = useState(null);
    const pendingSyncBusy = useRef(false);
    const [hasPendingSync, setHasPendingSync] = useState(false);
    const [parentSyncConflict, setParentSyncConflict] = useState(null);
    const parentCodeRef = useRef(syncCode); parentCodeRef.current=syncCode;
    const resumePendingSync = async (code=syncCode, resolution={}) => {
        const raw=localStorage.getItem(parentPendingKey(code));
        if(!raw || pendingSyncBusy.current)return null;
        pendingSyncBusy.current=true;
        try {
            const intent=JSON.parse(raw);
            const next=await updateSyncKeys(code,intent.base,intent.updates,{...parentTransport(code),...resolution});
            if(localStorage.getItem(parentPendingKey(code))===raw)localStorage.removeItem(parentPendingKey(code));
            if(parentCodeRef.current===code){setCloudData(next);setHasPendingSync(false);setParentSyncConflict(null);setLastSyncTime(new Date());}
            return next;
        } catch(error) {
            if(error.code==='MERGE_CONFLICT' && parentCodeRef.current===code)setParentSyncConflict({...error.context,code,intentRaw:raw});
            throw error;
        } finally {pendingSyncBusy.current=false;}
    };
    const [isLoading, setIsLoading] = useState(false);
    const [lastSyncTime, setLastSyncTime] = useState(null);
    const [activeChild, setActiveChild] = useState('');
    const [activeTab, setActiveTab] = useState('tasks'); // 'tasks' | 'reward' | 'wheel' | 'oracle' | 'activity'

    // --- 交互表单状态 ---
    const [toast, setToast] = useState({ show: false, type: 'info', message: '' });
    const showToast = (type, message) => {
        setToast({ show: true, type, message });
        setTimeout(() => setToast({ show: false, type: 'info', message: '' }), 3500);
    };

    // 红包与扣款表单
    const [rewardSubTab, setRewardSubTab] = useState('packet'); // 'packet' | 'deduct'
    const [redPacketAmount, setRedPacketAmount] = useState('100');
    const [redPacketReason, setRedPacketReason] = useState('今天主动分担家务！');
    const [isSubmittingPacket, setIsSubmittingPacket] = useState(false);

    // 扣款表单
    const [deductAmount, setDeductAmount] = useState('50');
    const [deductReason, setDeductReason] = useState('共同承担家庭支出/分担开销');
    const [isSubmittingDeduct, setIsSubmittingDeduct] = useState(false);

    // 转盘表单
    const [selectedWheelType, setSelectedWheelType] = useState('gold'); // 'gold' | 'xp'
    const [wheelReason, setWheelReason] = useState('本周核心大关全勤奖励');
    const [isSubmittingWheel, setIsSubmittingWheel] = useState(false);

    // 邪恶惩罚表单
    const [evilReason, setEvilReason] = useState('作业磨蹭拖延到深夜');
    const [showEvilConfirm, setShowEvilConfirm] = useState(false);
    const [isSubmittingEvil, setIsSubmittingEvil] = useState(false);

    // 甲骨传书表单
    const [oracleText, setOracleText] = useState('');
    const [isSubmittingOracle, setIsSubmittingOracle] = useState(false);

    // 设备信息抽屉
    const [showDeviceDrawer, setShowDeviceDrawer] = useState(false);

    // --- 1. 启动时解析 URL 参数（处理扫码一键绑定） ---
    useEffect(() => {
        try {
            const urlObj = new URL(window.location.href);
            let code = urlObj.searchParams.get('code') || urlObj.searchParams.get('syncCode');
            let token = urlObj.searchParams.get('token') || urlObj.searchParams.get('pairToken');
            let role = urlObj.searchParams.get('role');

            // 兼顾 hash 传参 (#code=xxx&token=yyy)
            if (!code && window.location.hash) {
                const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
                code = hashParams.get('code') || hashParams.get('syncCode');
                token = hashParams.get('token') || hashParams.get('pairToken');
                role = hashParams.get('role');
            }

            if (code) {
                const effectiveRole = role ? decodeURIComponent(role) : '爸爸';
                const effectiveToken = token ? decodeURIComponent(token) : '';

                localStorage.setItem('parent_sync_code', code);
                localStorage.setItem('parent_role', effectiveRole);
                if (effectiveToken) localStorage.setItem('parent_pair_token', effectiveToken);
                localStorage.setItem('parent_is_bound', 'true');

                setSyncCode(code);
                setOperatorRole(effectiveRole);
                if (effectiveToken) setPairToken(effectiveToken);
                setIsBound(true);

                // 立即触发拉取云端并配对
                loadCloudData(code, false, effectiveToken, effectiveRole);

                // 清理 URL 参数，保持地址栏干净安全
                window.history.replaceState({}, document.title, window.location.pathname);
            }
        } catch (e) {
            console.error('URL parse failed:', e);
        }
    }, []);

    // --- 2. 拉取云端数据核心方法 ---
    const loadCloudData = async (codeToUse = syncCode, silent = false, tokenOverride = null, roleOverride = null) => {
        if (!codeToUse) return null;
        if (!silent) setIsLoading(true);
        try {
            const resp = await fetchParentCloud(codeToUse);
            const secureIdentity=deviceAccess.required(codeToUse)?deviceAccess.credential(codeToUse,'parent'):null;
            if(secureIdentity){setDeviceId(secureIdentity.id);setOperatorRole(secureIdentity.label);localStorage.setItem('parent_device_id',secureIdentity.id);localStorage.setItem('parent_role',secureIdentity.label);}
            if (resp.status === 401) {
                console.warn('设备未授权或已被吊销');
                localStorage.removeItem('parent_device_id');
                localStorage.removeItem('parent_pair_token');
                localStorage.removeItem('parent_is_bound');
                setIsBound(false);
                if (!silent) showToast('warning', '本设备未授权或已被解除绑定。');
                return null;
            }
            if (resp.status === 404) {
                console.warn('云端尚未上传该同步码数据，等待电脑主程序上传同步');
                setCloudData(null);
                setIsBound(true);
                localStorage.setItem('parent_is_bound', 'true');
                return null;
            }
            if (!resp.ok) {
                throw new Error(`云端服务响应异常 (${resp.status})`);
            }
            let data = await resp.json();
            setCloudData(data);
            setLastSyncTime(new Date());
            setIsBound(true);
            localStorage.setItem('parent_is_bound', 'true');

            // 检查当前设备是否已被登记授权或已解绑
            const authConfigStr = data.app_authorized_parents_v1;
            let authConfig = { pairToken: '', devices: [], revokedDevices: {} };
            if (authConfigStr) {
                try { authConfig = JSON.parse(authConfigStr); } catch (e) {}
            }
            if (authConfig && Array.isArray(authConfig.devices)) {
                if (authConfig.securityVersion !== 1) authConfig = mergeLegacyParentAccess({}, authConfig);
                else authConfig.devices = consolidateLegacyDevices(authConfig.devices);
            }

            const currentDevId = secureIdentity?.id||deviceId;
            const currentFp = fingerprint || getDeviceFingerprint();
            const revokedMap = (authConfig && typeof authConfig.revokedDevices === 'object') ? authConfig.revokedDevices : {};
            const isRevoked = Boolean(revokedMap[currentDevId] || (currentFp && revokedMap[currentFp]));

            // 核心防护：若电脑主程序已将本设备解除绑定，立即清空本地授权并退出，绝不自愈重登
            if (isRevoked) {
                localStorage.removeItem('parent_is_bound');
                localStorage.removeItem('parent_pair_token');
                localStorage.removeItem('parent_sync_code');
                setSyncCode('');
                setIsBound(false);
                if (!silent) showToast('warning', '本手机已被电脑主程序解除绑定，如需使用请重新扫码。');
                return data;
            }

            // 查找当前设备是否已在已绑定列表中（支持 deviceId、authorizedDeviceIds 数组、或硬件 fingerprint 匹配）
            const existingDev = (authConfig.devices || []).find(d => {
                if (!d) return false;
                if (d.deviceId === currentDevId) return true;
                if (Array.isArray(d.authorizedDeviceIds) && d.authorizedDeviceIds.includes(currentDevId)) return true;
                if (currentFp && d.fingerprint && d.fingerprint === currentFp) return true;
                return false;
            });
            const activeRole = roleOverride || operatorRole;
            const localToken = tokenOverride || pairToken || localStorage.getItem('parent_pair_token');
            const hasLocalBound = (localStorage.getItem('parent_is_bound') === 'true') || Boolean(localStorage.getItem('parent_sync_code'));

            if (existingDev) {
                setIsBound(true);
                localStorage.setItem('parent_is_bound', 'true');
                // 同步本地角色为已注册角色
                if (existingDev.role && existingDev.role !== activeRole) {
                    setOperatorRole(existingDev.role);
                    localStorage.setItem('parent_role', existingDev.role);
                }
                // 智能凭据同步：若当前沙盒的 deviceId 尚未记录在该设备的 authorizedDeviceIds 中，触发一次智能聚合
                const isIdRecorded = existingDev.deviceId === currentDevId ||
                    (Array.isArray(existingDev.authorizedDeviceIds) && existingDev.authorizedDeviceIds.includes(currentDevId));
                if (!isIdRecorded) {
                    data = await registerCurrentDevice(data, codeToUse, authConfig, currentDevId, existingDev.role || activeRole);
                }
            } else if (hasLocalBound || (localToken && authConfig.pairToken && localToken === authConfig.pairToken) || (!authConfig.pairToken && localToken)) {
                // 本机此前已在本地绑定，或持有配对 token：自动自愈登记本设备并保持登入
                data = await registerCurrentDevice(data, codeToUse, authConfig, currentDevId, activeRole);
                setIsBound(true);
            } else if (!authConfig.devices || authConfig.devices.length === 0) {
                // 首次初始化自动绑定
                data = await registerCurrentDevice(data, codeToUse, authConfig, currentDevId, activeRole);
                setIsBound(true);
            } else {
                // 仅当从未绑定过的新访客设备，且未持有配对凭证时，才保持未绑定以显示配对界面
                setIsBound(false);
            }

            // 初始化活跃孩子
            let profiles = [];
            try { profiles = JSON.parse(data.app_profiles_v1 || '[]'); } catch (e) {}
            if (profiles.length > 0 && !activeChild) {
                setActiveChild(profiles[0].name);
            }

            const pending=localStorage.getItem(parentPendingKey(codeToUse));
            setHasPendingSync(!!pending);
            if(pending) {
                try {data=(await resumePendingSync(codeToUse))||data;}
                catch {if(!silent)showToast('warning','有一笔操作尚未确认，已保留，恢复连接后可重试。');}
            }
            return data;
        } catch (err) {
            if(err.registrationFailed){setIsBound(false);localStorage.removeItem('parent_is_bound');}
            if(err.code==='AUTH_REQUIRED'||err.code==='AUTH_DOWNGRADE'||deviceAccess.required(codeToUse)){
                setIsBound(false);setCloudData(null);localStorage.removeItem('parent_is_bound');
                setAuthError(err.message||'请重新配对设备。');
            }
            console.error('Fetch cloud data error:', err);
            if (!silent) showToast('error', err.message || '获取云端数据失败');
            return null;
        } finally {
            if (!silent) setIsLoading(false);
        }
    };

    // 辅助：向云端注册本设备信息并持久化本地凭证（智能聚合微信与系统浏览器等多入口）
    const registerCurrentDevice = async (currentCloudData, code, authConfig, devId, roleToUse = operatorRole) => {
        try {
            const { osName, platformKey } = getDevicePlatformInfo();
            const currentFp = fingerprint || getDeviceFingerprint();

            const { devices: updatedDevices } = mergeParentDevices(authConfig.devices || [], {
                deviceId: devId,
                fingerprint: currentFp,
                role: roleToUse,
                osName,
                platform: platformKey,
                boundAt: Date.now()
            });

            const updatedPairToken = authConfig.pairToken || pairToken || localStorage.getItem('parent_pair_token') || ('token_' + Math.random().toString(36).slice(2, 10));
            const updatedAuthConfig = mergeLegacyParentAccess({}, {
                pairToken: updatedPairToken,
                devices: updatedDevices,
                revokedDevices: authConfig.revokedDevices
            });
            if (updatedAuthConfig.revokedDevices[devId] || updatedAuthConfig.revokedDevices[currentFp]) {
                throw new Error('此入口仍有较新的撤销记录，请检查手机时间后重新授权。');
            }

            const payload = await updateSyncKeys(code,currentCloudData,{
                app_authorized_parents_v1:JSON.stringify(updatedAuthConfig)
            },parentTransport(code));

            // 本地持久化凭据（确保刷新或重新进入无需重新绑定）
            localStorage.setItem('parent_is_bound', 'true');
            localStorage.setItem('parent_sync_code', code);
            localStorage.setItem('parent_role', roleToUse);
            localStorage.setItem('parent_device_id', devId);
            localStorage.setItem('parent_fingerprint', currentFp);
            if (updatedPairToken) {
                localStorage.setItem('parent_pair_token', updatedPairToken);
                setPairToken(updatedPairToken);
            }

            setCloudData(payload);
            setIsBound(true);
            return payload;
        } catch (e) {
            e.registrationFailed=true;
            throw e;
        }
    };

    // --- 3. 手动密码授权绑定 ---
    const handleManualAuth = async (e) => {
        e.preventDefault();
        setAuthError('');
        const trimmedCode = inputSyncCode.trim();
        if (!trimmedCode) {
            setAuthError('请输入家庭私密同步码！');
            return;
        }
        setAuthLoading(true);
        try {
            const resp = await fetchParentCloud(trimmedCode);
            if (resp.status === 401) {
                console.warn('设备未授权或已被吊销');
                localStorage.removeItem('parent_device_id');
                localStorage.removeItem('parent_pair_token');
                localStorage.removeItem('parent_is_bound');
                setIsBound(false);
                if (!silent) showToast('warning', '本设备未授权或已被解除绑定。');
                return null;
            }
            if (resp.status === 404) {
                throw new Error('未找到该同步码对应的数据，请核对是否与电脑主程序一致！');
            }
            if (!resp.ok) throw new Error('云端服务连接失败，请稍后重试');
            const data = await resp.json();
            if(deviceAccess.required(trimmedCode)){
                await loadCloudData(trimmedCode);
                setSyncCode(trimmedCode);localStorage.setItem('parent_sync_code',trimmedCode);
                return;
            }

            // 校验家长密码 (彻底兼容 useStickyState 的 JSON.stringify 引号序列化包裹)
            let cloudPwd = data.app_settings_password;
            if (cloudPwd !== undefined && cloudPwd !== null) {
                if (typeof cloudPwd === 'string') {
                    const trimmed = cloudPwd.trim();
                    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
                        try {
                            cloudPwd = JSON.parse(trimmed);
                        } catch (err) {
                            cloudPwd = trimmed.slice(1, -1);
                        }
                    } else {
                        cloudPwd = trimmed;
                    }
                }
            }
            cloudPwd = (cloudPwd || '').toString().trim();

            // 若电脑主程序设置了非空密码，则输入必须完全相符；若未设密码（为空），直接放行
            if (cloudPwd !== '') {
                if (inputPassword.trim() !== cloudPwd) {
                    throw new Error('家长安全密码不正确！请在电脑主程序【设置】→【家长】中查看或修改密码。若未设密码可直接留空。');
                }
            }

            let authConfig = { pairToken: '', devices: [] };
            try { authConfig = JSON.parse(data.app_authorized_parents_v1 || '{}'); } catch(err) {}
            if (authConfig && Array.isArray(authConfig.devices)) {
                authConfig.devices = consolidateLegacyDevices(authConfig.devices);
            }
            const confirmed=await registerCurrentDevice(data, trimmedCode, authConfig, deviceId, inputRole);
            setSyncCode(trimmedCode);setOperatorRole(inputRole);setIsBound(true);
            setCloudData(confirmed);
            showToast('success', `🎉 绑定成功！欢迎【${inputRole}】进入护航看板`);
        } catch (err) {
            setAuthError(err.message || '绑定失败，请核对信息');
        } finally {
            setAuthLoading(false);
        }
    };

    // 初始化时加载数据
    useEffect(() => {
        if (syncCode) {
            loadCloudData(syncCode);
        }
    }, [syncCode]);

    const parentPollRef = useRef(null);
    parentPollRef.current = { ts: cloudData?._syncTs || 0, loadCloudData };
    useEffect(() => {
        if (!syncCode || !isBound) return;
        return startVisibleSyncPoll({
            initialDelay: 15000,
            interval: () => 15000,
            run: async signal => {
                try {
                    const { ts } = await readSyncVersion(syncCode, { fetchImpl: parentFetch, signal });
                    if (signal.aborted || parentCodeRef.current !== syncCode) return;
                    const current = parentPollRef.current;
                    if (ts > current.ts) await current.loadCloudData(syncCode, true);
                } catch (error) {
                    if (!signal.aborted && parentCodeRef.current === syncCode &&
                        (error.code === 'AUTH_REQUIRED' || error.code === 'AUTH_DOWNGRADE')) {
                        setIsBound(false);
                        setCloudData(null);
                        setAuthError(error.message);
                    }
                    throw error;
                }
            },
        });
    }, [syncCode, isBound]);

    // --- 5. 解析业务数据 ---
    const profiles = useMemo(() => {
        if (!cloudData?.app_profiles_v1) return [{ name: '宝贝', icon: '👦' }];
        try {
            const arr = JSON.parse(cloudData.app_profiles_v1);
            return Array.isArray(arr) && arr.length > 0 ? arr : [{ name: '宝贝', icon: '👦' }];
        } catch (e) {
            return [{ name: '宝贝', icon: '👦' }];
        }
    }, [cloudData]);

    // 保证选中的孩子有效
    useEffect(() => {
        if (profiles.length > 0 && (!activeChild || !profiles.some(p => p.name === activeChild))) {
            setActiveChild(profiles[0].name);
        }
    }, [profiles, activeChild]);

    const activeProfile = profiles.find(p => p.name === activeChild) || profiles[0];

    const tasks = useMemo(() => {
        if (!cloudData?.app_tasks_v2) return {};
        try {
            const parsed = JSON.parse(cloudData.app_tasks_v2);
            return (parsed && typeof parsed === 'object') ? parsed : {};
        } catch (e) {
            return {};
        }
    }, [cloudData]);

    const checkins = useMemo(() => {
        if (!cloudData?.app_checkins_v2) return {};
        try {
            const parsed = JSON.parse(cloudData.app_checkins_v2);
            return (parsed && typeof parsed === 'object') ? parsed : {};
        } catch (e) {
            return {};
        }
    }, [cloudData]);

    const activeBuffs = useMemo(() => {
        if (!cloudData?.app_active_buffs_v1) return {};
        try {
            const parsed = JSON.parse(cloudData.app_active_buffs_v1);
            return (parsed && typeof parsed === 'object') ? parsed : {};
        } catch (e) {
            return {};
        }
    }, [cloudData]);

    const achievements = useMemo(() => {
        if (!cloudData?.app_achievements_v1) return {};
        try {
            const parsed = JSON.parse(cloudData.app_achievements_v1);
            return (parsed && typeof parsed === 'object') ? parsed : {};
        } catch (e) {
            return {};
        }
    }, [cloudData]);

    const wheelHistory = useMemo(() => {
        if (!cloudData?.app_wheel_history) return {};
        try {
            const parsed = JSON.parse(cloudData.app_wheel_history);
            return (parsed && typeof parsed === 'object') ? parsed : {};
        } catch (e) {
            return {};
        }
    }, [cloudData]);

    const xpHistory = useMemo(() => {
        if (!cloudData?.app_xp_history) return {};
        try {
            const parsed = JSON.parse(cloudData.app_xp_history);
            return (parsed && typeof parsed === 'object') ? parsed : {};
        } catch (e) {
            return {};
        }
    }, [cloudData]);

    // 计算当前孩子的财富与经验与星星（与主程序 calculateTotalGold / currentXP 算法 100% 同步）
    const { goldBalance, totalXp, starCount } = useMemo(() => {
        if (!cloudData || !activeChild) return { goldBalance: 0, totalXp: 0, starCount: 0 };
        let stars = 0;
        try {
            const starData = JSON.parse(cloudData.app_stars_v1 || '{}');
            if (starData && typeof starData === 'object') {
                stars = starData[activeChild] || 0;
            }
        } catch (e) {}

        const gold = calculateTotalGold(checkins, wheelHistory, activeChild, activeBuffs, tasks);
        const xp = calculateTotalXP(activeChild, checkins, tasks, wheelHistory, achievements, xpHistory);

        return { goldBalance: Math.max(0, gold), totalXp: Math.max(0, xp), starCount: stars };
    }, [cloudData, activeChild, checkins, wheelHistory, activeBuffs, tasks, achievements, xpHistory]);

    // 与主程序一致的等级计算
    const levelInfo = useMemo(() => getLevelInfo(totalXp), [totalXp]);
    const nextLevelInfo = useMemo(() => getNextLevelInfo(levelInfo.level), [levelInfo.level]);
    const xpNeededForNext = nextLevelInfo ? Math.max(0, nextLevelInfo.xp - totalXp) : 0;
    const levelProgressPercent = nextLevelInfo 
        ? Math.min(100, Math.round(((totalXp - levelInfo.xp) / Math.max(1, (nextLevelInfo.xp - levelInfo.xp))) * 100))
        : 100;

    // 计算周一到周日区间
    const weekRange = useMemo(() => {
        const now = new Date();
        const day = now.getDay() || 7; // 周一为1，周日为7
        const monday = new Date(now);
        monday.setDate(now.getDate() - day + 1);
        const sunday = new Date(now);
        sunday.setDate(now.getDate() - day + 7);
        const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        return { start: fmt(monday), end: fmt(sunday) };
    }, []);

    // 计算今日打卡进度与任务列表（明确独立出伴读阅读专栏与习惯养成规范，与主程序泳道完全对齐）
    const todayDateKey = getLocalDateKey(0);
    const { 
        dailyMustTasks, 
        readingTasks,
        habitTasks,
        weeklyOptionalTasks, 
        countTasks, 
        dailyMustDoneCount, 
        dailyMustTotalCount, 
        totalTodayDoneCount, 
        totalTodayCount 
    } = useMemo(() => {
        const childCheckins = (checkins && typeof checkins === 'object') ? (checkins[activeChild] || {}) : {};
        
        let allChildTasks = [];
        if (Array.isArray(tasks)) {
            allChildTasks = tasks.filter(t => t && (!t.assignedTo || t.assignedTo === activeChild));
        } else if (tasks && typeof tasks === 'object') {
            allChildTasks = Array.isArray(tasks[activeChild]) ? tasks[activeChild] : [];
        }

        // 过滤正在进行中的任务（排除未开始任务、已提前达成任务、按次已达成归档任务）
        const ongoing = allChildTasks.filter(task => {
            if (!task) return false;
            if (isReadingTask(task)) return isActiveReading(task, todayDateKey);
            if (task.earlyCompleted) return false;
            if (task.startDate && todayDateKey < task.startDate) return false;
            const freq = task.frequencyType || 'count';
            const isReading = isReadingTask(task);
            const isHabit = isHabitTask(task);
            // 每日必做、每周选做、伴读、生活习惯不按总目标次数自动归档，始终在进行中
            if (!isReading && !isHabit && freq === 'count') {
                const rec = childCheckins[task.id] || {};
                const currentCount = Object.keys(rec).length;
                if (currentCount >= (task.targetCount || 1)) return false; // 已达成目标归档
            }
            return true;
        });

        const dailyMust = [];
        const readingList = [];
        const habitList = [];
        const weeklyOpt = [];
        const countList = [];

        ongoing.forEach(task => {
            const taskRecord = childCheckins[task.id] || {};
            const checkinVal = taskRecord[todayDateKey];
            const isCompletedToday = Array.isArray(checkinVal) ? checkinVal.length > 0 : !!checkinVal;

            if (isReadingTask(task)) {
                // 伴读阅读专栏独立模块
                readingList.push({
                    ...task,
                    displayName: bookTitle(task),
                    meter: readingMeter(task.readingConfig, taskRecord, todayDateKey),
                    isCompleted: isReadToday(task, taskRecord, todayDateKey),
                    checkinVal,
                    readingConfig: task.readingConfig || {}
                });
            } else if (isHabitTask(task)) {
                // 生活习惯养成独立模块
                habitList.push({
                    ...task,
                    displayName: task.name || task.title || '习惯规范',
                    isCompleted: isCompletedToday,
                    checkinVal,
                    habitConfig: task.habitConfig || {}
                });
            } else if (task.frequencyType === 'daily_must') {
                // 每日必做任务
                dailyMust.push({
                    ...task,
                    displayName: task.name || task.title || '必做任务',
                    isCompleted: isCompletedToday,
                    checkinVal
                });
            } else if (task.frequencyType === 'weekly_optional') {
                // 每周选做任务
                const weekCheckins = Object.keys(taskRecord).filter(d => d >= weekRange.start && d <= weekRange.end).length;
                const weeklyTarget = task.weeklyTargetCount ?? 3;
                weeklyOpt.push({
                    ...task,
                    displayName: task.name || task.title || '选做任务',
                    isCompleted: isCompletedToday,
                    weekCheckins,
                    weeklyTarget,
                    isWeeklyReached: weekCheckins >= weeklyTarget,
                    checkinVal
                });
            } else {
                // 目标按次任务
                const totalCount = Object.keys(taskRecord).length;
                const targetCount = task.targetCount || 1;
                countList.push({
                    ...task,
                    displayName: task.name || task.title || '按次打卡',
                    isCompleted: isCompletedToday,
                    totalCount,
                    targetCount,
                    checkinVal
                });
            }
        });

        const dailyDone = dailyMust.filter(t => t.isCompleted).length;
        const totalDone = ongoing.filter(t => {
            const rec = childCheckins[t.id]?.[todayDateKey];
            return Array.isArray(rec) ? rec.length > 0 : !!rec;
        }).length;

        return {
            dailyMustTasks: dailyMust,
            readingTasks: readingList,
            habitTasks: habitList,
            weeklyOptionalTasks: weeklyOpt,
            countTasks: countList,
            dailyMustDoneCount: dailyDone,
            dailyMustTotalCount: dailyMust.length,
            totalTodayDoneCount: totalDone,
            totalTodayCount: ongoing.length
        };
    }, [tasks, checkins, activeChild, todayDateKey, weekRange]);

    // 完成度优先以每日必做为准，若无必做则按进行中总任务计算
    const completionRate = dailyMustTotalCount > 0 
        ? Math.round((dailyMustDoneCount / dailyMustTotalCount) * 100) 
        : (totalTodayCount > 0 ? Math.round((totalTodayDoneCount / totalTodayCount) * 100) : 100);

    // 解析甲骨传书列表
    const oracleMessages = useMemo(() => {
        if (!cloudData?.app_global_messages_v2) return [];
        try {
            const list = JSON.parse(cloudData.app_global_messages_v2);
            if (!Array.isArray(list)) return [];
            return list.filter(m => m && (m.expire || 0) > Date.now()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        } catch (e) {
            return [];
        }
    }, [cloudData]);

    // 解析家长历史操作列表
    const parentActions = useMemo(() => {
        if (!cloudData?.app_parent_actions_v1) return [];
        try {
            const list = JSON.parse(cloudData.app_parent_actions_v1);
            if (!Array.isArray(list)) return [];
            return list.filter(Boolean).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        } catch (e) {
            return [];
        }
    }, [cloudData]);

    // --- 6. 核心操作提交助手 ---
    const updateCloudKeys = async (updates) => {
        if (!syncCode || pendingSyncBusy.current) return false;
        try {
            if(localStorage.getItem(parentPendingKey(syncCode))) {
                await resumePendingSync(syncCode);
                showToast('info','上一笔操作已确认。本次新操作尚未发送，请核对后再提交。');
                return false;
            }
            const base=Object.fromEntries(Object.keys(updates).filter(k=>k in (cloudData||{})).map(k=>[k,cloudData[k]]));
            // Persist the semantic intent before HTTP; replay keeps action IDs.
            localStorage.setItem(parentPendingKey(syncCode),JSON.stringify({base,updates}));
            setHasPendingSync(true);
            const confirmed=await resumePendingSync(syncCode);
            return !!confirmed;
        } catch(err) {
            showToast('error',err.code==='MERGE_CONFLICT'?'其他设备修改了相同内容，这笔操作已保留，请先核对双方数据。':err.message||'操作尚未确认，已保留待重试');
            return false;
        }
    };

    // 操作 1：发红包 (赐福进贡)
    const handleSendRedPacket = async () => {
        const amount = parseInt(redPacketAmount, 10);
        if (isNaN(amount) || amount <= 0) {
            showToast('warning', '请输入有效的红包金元宝数量！');
            return;
        }
        setIsSubmittingPacket(true);
        try {
            const newAction = {
                id: `act_rp_${newSyncOperationId()}`,
                type: 'red_packet',
                targetChild: activeChild,
                operatorRole,
                operatorDeviceId: deviceId,
                amount,
                reason: redPacketReason.trim(),
                timestamp: Date.now(),
                status: 'pending'
            };

            const currentActions = parentActions;
            const updatedActions = appendParentAction(currentActions,newAction,deviceAccess.required(syncCode));

            const ok = await updateCloudKeys({
                app_parent_actions_v1: JSON.stringify(updatedActions)
            });

            if (ok) {
                showToast('success', `🧧 已向【${activeChild}】封赏 ${amount} 金元宝红包！`);
                setRedPacketReason('');
            }
        } finally {
            setIsSubmittingPacket(false);
        }
    };

    // 操作 1.5：发起扣款 (家庭支出共担/违约惩戒)
    const handleSendDeduction = async () => {
        const amount = parseInt(deductAmount, 10);
        if (isNaN(amount) || amount <= 0) {
            showToast('warning', '请输入有效的扣款金元宝数量！');
            return;
        }
        setIsSubmittingDeduct(true);
        try {
            const newAction = {
                id: `act_dd_${newSyncOperationId()}`,
                type: 'deduction',
                targetChild: activeChild,
                operatorRole,
                operatorDeviceId: deviceId,
                amount,
                reason: deductReason.trim() || '家庭支出分担或违约扣除',
                timestamp: Date.now(),
                status: 'pending'
            };

            const currentActions = parentActions;
            const updatedActions = appendParentAction(currentActions,newAction,deviceAccess.required(syncCode));

            const ok = await updateCloudKeys({
                app_parent_actions_v1: JSON.stringify(updatedActions)
            });

            if (ok) {
                showToast('success', `📉 已向【${activeChild}】下达扣除 ${amount} 金元宝的通知！`);
            }
        } finally {
            setIsSubmittingDeduct(false);
        }
    };

    // 操作 2：奖励额外转盘
    const handleRewardWheel = async () => {
        setIsSubmittingWheel(true);
        try {
            const wheelName = selectedWheelType === 'xp' ? '经验XP转盘' : '金元宝转盘';
            const newAction = {
                id: `act_wh_${newSyncOperationId()}`,
                type: 'extra_wheel',
                wheelType: selectedWheelType,
                count: 1,
                targetChild: activeChild,
                operatorRole,
                operatorDeviceId: deviceId,
                reason: wheelReason.trim(),
                timestamp: Date.now(),
                status: 'pending'
            };

            const currentActions = parentActions;
            const updatedActions = appendParentAction(currentActions,newAction,deviceAccess.required(syncCode));

            const ok = await updateCloudKeys({
                app_parent_actions_v1: JSON.stringify(updatedActions)
            });

            if (ok) {
                showToast('success', `🎁 已成功赏赐【${activeChild}】一次【${wheelName}】！`);
            }
        } finally {
            setIsSubmittingWheel(false);
        }
    };

    // 操作 3：下达戒律惩罚 (邪恶转盘)
    const handleExecuteEvil = async () => {
        setIsSubmittingEvil(true);
        try {
            const newAction = {
                id: `act_ev_${newSyncOperationId()}`,
                type: 'evil_wheel',
                targetChild: activeChild,
                operatorRole,
                operatorDeviceId: deviceId,
                reason: evilReason.trim(),
                timestamp: Date.now(),
                status: 'pending'
            };

            const currentActions = parentActions;
            const updatedActions = appendParentAction(currentActions,newAction,deviceAccess.required(syncCode));

            const ok = await updateCloudKeys({
                app_parent_actions_v1: JSON.stringify(updatedActions)
            });

            if (ok) {
                showToast('error', `🚨 已对【${activeChild}】下达邪恶惩戒敕令！`);
                setShowEvilConfirm(false);
            }
        } finally {
            setIsSubmittingEvil(false);
        }
    };

    // 操作 4：甲骨传书留言
    const handleCarveOracle = async () => {
        if (!oracleText.trim()) {
            showToast('warning', '请输入要铭刻的寄语内容！');
            return;
        }
        setIsSubmittingOracle(true);
        try {
            const cleanText = oracleText.trim().slice(0, 32);
            const newMsg = {
                id: `msg_parent_${newSyncOperationId()}`,
                ...(deviceAccess.required(syncCode)?{operatorDeviceId:deviceId}:{}),
                text: cleanText,
                author: operatorRole,
                isParent: true,
                parentRole: operatorRole,
                expire: Date.now() + 24 * 60 * 60 * 1000,
                timestamp: Date.now(),
                blessings: 0,
                blessedBy: {}
            };

            const currentList = oracleMessages;
            const updatedList = deviceAccess.required(syncCode)?[newMsg,...currentList]:[newMsg, ...currentList].slice(0, 50);

            const ok = await updateCloudKeys({
                app_global_messages_v2: JSON.stringify(updatedList)
            });

            if (ok) {
                showToast('success', '🪶 寄语铭刻成功！已在主程序甲骨大厅置顶展示。');
                setOracleText('');
            }
        } finally {
            setIsSubmittingOracle(false);
        }
    };

    // 操作 5：撤回寄语
    const handleDeleteOracle = async (msgId) => {
        const currentList = oracleMessages;
        if(deviceAccess.required(syncCode)&&currentList.find(m=>m.id===msgId)?.operatorDeviceId!==deviceId){showToast('error','只能撤回本设备发布的寄语。');return;}
        const updatedList = currentList.filter(m => m.id !== msgId);
        const ok = await updateCloudKeys({
            app_global_messages_v2: JSON.stringify(updatedList)
        });
        if (ok) {
            showToast('success', '已撤回该条寄语！');
        }
    };

    // --- 7. 未绑定或未登录视图 ---
    if (!syncCode || !isBound) {
        return (
            <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center items-center p-4">
                <div className="w-full max-w-md bg-slate-900 border border-indigo-500/30 rounded-3xl p-6 sm:p-8 shadow-2xl shadow-indigo-950/80">
                    <a className="block p-3 mb-4 rounded-xl bg-indigo-700/80 hover:bg-indigo-700 text-white text-center text-xs font-bold transition-colors" href={`/security.html?code=${encodeURIComponent(inputSyncCode||syncCode||'')}`}>设备配对 / 重新授权</a>
                    <div className="text-center mb-6">
                        <div className="w-16 h-16 mx-auto mb-3 rounded-2xl bg-indigo-600/20 border border-indigo-400/40 flex items-center justify-center text-3xl shadow-inner shadow-indigo-500/40">
                            🛡️
                        </div>
                        <h1 className="text-xl font-black bg-gradient-to-r from-amber-300 via-yellow-200 to-indigo-200 bg-clip-text text-transparent">
                            时空市集 · 家长护航台
                        </h1>
                        <p className="text-xs text-slate-400 mt-1">专属手机督学看板 · 赏罚互动与打卡护航</p>
                    </div>

                    {/* 切换授权模式标签 */}
                    <div className="grid grid-cols-2 bg-slate-800/80 p-1 rounded-2xl border border-slate-700/60 mb-5">
                        <button
                            type="button"
                            onClick={() => setAuthMode('scan')}
                            className={`py-2 text-xs font-bold rounded-xl transition-all ${authMode === 'scan' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-400 hover:text-slate-200'}`}
                        >
                            📷 扫码一键绑定
                        </button>
                        <button
                            type="button"
                            onClick={() => setAuthMode('manual')}
                            className={`py-2 text-xs font-bold rounded-xl transition-all ${authMode === 'manual' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-400 hover:text-slate-200'}`}
                        >
                            🔑 手动输入密码
                        </button>
                    </div>

                    {authMode === 'scan' ? (
                        <div className="space-y-4 text-center py-2">
                            <div className="bg-indigo-950/40 border border-indigo-500/30 rounded-2xl p-5 text-left space-y-3">
                                <h3 className="text-xs font-bold text-indigo-300 flex items-center gap-1.5">
                                    <span>💡</span> 极简扫码绑定步骤：
                                </h3>
                                <ol className="text-xs text-slate-300 space-y-2 list-decimal list-inside leading-relaxed">
                                    <li>在电脑/平板打开<b>时空市集主程序</b>。</li>
                                    <li>进入<b>【设置】→【家长防沉迷与安全】</b>。</li>
                                    <li>在“家长手机看板”中点击<b>【扫码绑定新手机】</b>。</li>
                                    <li>选择您的身份（爸爸/妈妈），使用手机相机或微信<b>扫一扫</b>屏幕二维码即可秒通！</li>
                                </ol>
                            </div>
                            <p className="text-[11px] text-slate-400">
                                扫码后将自动完成硬件密钥配对与身份烙印，无需重复登录。
                            </p>
                        </div>
                    ) : (
                        <form onSubmit={handleManualAuth} className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold text-slate-300 mb-1">家庭同步码 (Sync Code)</label>
                                <input
                                    type="text"
                                    value={inputSyncCode}
                                    onChange={e => setInputSyncCode(e.target.value)}
                                    placeholder="如: 小明成长记2025"
                                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-indigo-400"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-300 mb-1">家长安全密码 (主程序【设置】→【家长】中设置)</label>
                                <input
                                    type="password"
                                    value={inputPassword}
                                    onChange={e => setInputPassword(e.target.value)}
                                    placeholder="电脑主程序家长安全密码 (未设密码请留空)"
                                    className="w-full bg-slate-800 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-indigo-400"
                                />
                                <p className="text-[11px] text-slate-400 mt-1">
                                    💡 提示：与电脑主程序【设置】→【家长】中的“家长安全密码”一致。电脑端默认未设密码，直接留空即可绑定。
                                </p>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-300 mb-1">选择当前手机归属身份</label>
                                <div className="grid grid-cols-3 gap-2">
                                    {['爸爸', '妈妈', '长辈'].map(role => (
                                        <button
                                            key={role}
                                            type="button"
                                            onClick={() => setInputRole(role)}
                                            className={`py-2 text-xs font-bold rounded-xl border transition-all ${inputRole === role ? 'bg-indigo-600 border-indigo-400 text-white' : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'}`}
                                        >
                                            {role === '爸爸' ? '👑 爸爸' : role === '妈妈' ? '🌸 妈妈' : '👴 长辈'}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {authError && (
                                <div className="p-3 bg-red-950/60 border border-red-500/40 rounded-xl text-xs text-red-300 flex items-center gap-2">
                                    <span>⚠️</span> <span>{authError}</span>
                                </div>
                            )}

                            <button
                                type="submit"
                                disabled={authLoading}
                                className="w-full py-3 bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 text-white text-xs font-bold rounded-xl shadow-md shadow-indigo-600/30 transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-98 disabled:opacity-50"
                            >
                                {authLoading ? '⏳ 正在连接云端验证中...' : '🔗 确认授权并绑定本设备'}
                            </button>
                        </form>
                    )}
                </div>
            </div>
        );
    }

    // --- 8. 主看板已绑定视图 ---
    return (
        <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col pb-24">
            {/* 顶部状态栏与身份指示 */}
            <header className="sticky top-0 z-40 bg-slate-900/90 backdrop-blur-md border-b border-slate-800/80 px-4 py-3 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                    <button
                        type="button"
                        onClick={() => setShowDeviceDrawer(true)}
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-indigo-300 hover:bg-indigo-500/25 transition-colors text-xs font-bold"
                        title="查看当前设备与身份设置"
                    >
                        <span>{operatorRole === '爸爸' ? '👑' : operatorRole === '妈妈' ? '🌸' : '👴'}</span>
                        <span>{operatorRole}的护航手机</span>
                        <span className="text-[10px] text-indigo-400">▾</span>
                    </button>
                </div>

                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => loadCloudData(syncCode)}
                        disabled={isLoading}
                        className="p-1.5 text-slate-400 hover:text-slate-200 bg-slate-800 rounded-xl border border-slate-700/80 active:scale-95 transition-all text-xs flex items-center gap-1"
                        title="刷新数据"
                    >
                        <span className={`inline-block ${isLoading ? 'animate-spin' : ''}`}>🔄</span>
                        <span className="text-[10px] hidden sm:inline">刷新</span>
                    </button>
                </div>
            </header>

            {/* 快捷进入小贴士 */}
            <div className="bg-indigo-950/70 border-b border-indigo-500/20 px-4 py-1.5 flex items-center justify-between text-[11px] text-indigo-200">
                <div className="flex items-center gap-1.5 truncate">
                    <span>💡</span>
                    <span className="truncate">微信点右上角【···】选【添加到桌面】，下次一键直达</span>
                </div>
                <button
                    type="button"
                    onClick={() => setShowDeviceDrawer(true)}
                    className="text-amber-400 font-bold shrink-0 ml-2 hover:underline cursor-pointer"
                >
                    入口说明 →
                </button>
            </div>

            {/* 孩子切换水平滚动栏 */}
            {profiles.length > 1 && (
                <div className="bg-slate-900/50 border-b border-slate-800/60 px-4 py-2 flex items-center gap-2 overflow-x-auto no-scrollbar">
                    <span className="text-[11px] text-slate-400 shrink-0">当前孩子：</span>
                    {profiles.map(p => (
                        <button
                            key={p.name}
                            type="button"
                            onClick={() => setActiveChild(p.name)}
                            className={`px-3 py-1 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shrink-0 ${activeChild === p.name ? 'bg-indigo-600 text-white shadow-xs' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}
                        >
                            {p.avatar ? (
                                <img src={p.avatar} alt={p.name} className="w-4 h-4 rounded-full object-cover" />
                            ) : (
                                <span>{p.icon || '👦'}</span>
                            )}
                            <span>{p.name}</span>
                        </button>
                    ))}
                </div>
            )}

            {/* 孩子修为与今日修行看板卡片 */}
            <main className="p-4 space-y-4 max-w-lg mx-auto w-full">
                {parentSyncConflict && <SyncConflictDialog context={parentSyncConflict} onResolve={async side=>{
                    try {
                        const sameIntent=localStorage.getItem(parentPendingKey(syncCode))===parentSyncConflict.intentRaw;
                        await resumePendingSync(syncCode,sameIntent?{reviewedRevision:parentSyncConflict.remote.revision,
                            resolve:Object.fromEntries(parentSyncConflict.conflicts.map(c=>[c.key,side]))}:{});
                    } catch(e) {showToast('error',e.message);}
                }} />}
                {hasPendingSync && <div role="status" className="rounded-xl border border-amber-500/50 bg-amber-950/60 text-amber-100 p-3 text-sm">
                    有一笔操作等待云端确认，内容已保留。
                    <button className="ml-2 underline font-bold" onClick={async()=>{try{await resumePendingSync();showToast('success','已确认上一笔操作');}catch(e){showToast('error',e.message);}}}>重试确认</button>
                </div>}

                {/* 核心状态总览卡 */}
                {cloudData && <ParentClaims key={syncCode} code={syncCode} raw={cloudData[CLAIMS_KEY]} profiles={profiles}
                    deviceId={deviceId} refresh={()=>loadCloudData(syncCode,true)}/>}
                <section className="bg-gradient-to-br from-indigo-950/80 via-slate-900 to-slate-900 border border-indigo-500/30 rounded-3xl p-5 shadow-lg relative overflow-hidden">
                    <div className="absolute top-0 right-0 w-36 h-36 bg-amber-500/10 rounded-full blur-2xl pointer-events-none" />

                    <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-3">
                            <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-2xl shadow-inner overflow-hidden">
                                {activeProfile.avatar ? (
                                    <img src={activeProfile.avatar} alt={activeChild} className="w-full h-full object-cover" />
                                ) : (
                                    <span>{activeProfile.icon || '👦'}</span>
                                )}
                            </div>
                            <div>
                                <div className="flex items-center gap-2">
                                    <h2 className="text-base font-black text-white">{activeChild}</h2>
                                    <span className="px-2.5 py-0.5 rounded-full bg-gradient-to-r from-purple-500/25 to-indigo-500/25 border border-purple-400/40 text-amber-200 text-[10px] font-black flex items-center gap-1 shadow-xs">
                                        <span className="text-white">Lv.{levelInfo.level}</span>
                                        <span>{levelInfo.name}</span>
                                    </span>
                                </div>
                                <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-2">
                                    <span>
                                        {dailyMustTotalCount > 0 ? (
                                            <>今日必做：<b className="text-amber-400">{dailyMustDoneCount}</b> / {dailyMustTotalCount} 项</>
                                        ) : (
                                            <>今日打卡：<b className="text-amber-400">{totalTodayDoneCount}</b> / {totalTodayCount} 项</>
                                        )}
                                    </span>
                                    {levelInfo.era && (
                                        <>
                                            <span className="text-slate-600">·</span>
                                            <span className="text-slate-400">{levelInfo.era}</span>
                                        </>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* 圆环进度指示 */}
                        <div className="flex flex-col items-center">
                            <div className="relative w-12 h-12 flex items-center justify-center">
                                <svg className="w-12 h-12 transform -rotate-90">
                                    <circle cx="24" cy="24" r="19" stroke="currentColor" strokeWidth="4" className="text-slate-800" fill="transparent" />
                                    <circle
                                        cx="24" cy="24" r="19" stroke="currentColor" strokeWidth="4"
                                        strokeDasharray={119}
                                        strokeDashoffset={119 - (119 * completionRate) / 100}
                                        className="text-amber-400 transition-all duration-700"
                                        strokeLinecap="round"
                                        fill="transparent"
                                    />
                                </svg>
                                <span className="absolute text-[11px] font-black text-amber-300">{completionRate}%</span>
                            </div>
                        </div>
                    </div>

                    {/* 财富、经验、星星数据统计条（与主程序一致） */}
                    <div className="grid grid-cols-3 gap-2 bg-slate-950/60 p-3 rounded-2xl border border-slate-800/80 text-center">
                        <div>
                            <div className="text-[10px] text-slate-400 flex items-center justify-center gap-1">
                                <span>💰</span> 金元宝
                            </div>
                            <div className="text-sm font-black text-amber-400 mt-0.5">{goldBalance}</div>
                        </div>
                        <div>
                            <div className="text-[10px] text-slate-400 flex items-center justify-center gap-1">
                                <span>⚡</span> 累积经验
                            </div>
                            <div className="text-sm font-black text-indigo-300 mt-0.5">{totalXp}</div>
                        </div>
                        <div>
                            <div className="text-[10px] text-slate-400 flex items-center justify-center gap-1">
                                <span>⭐</span> 荣耀星
                            </div>
                            <div className="text-sm font-black text-yellow-300 mt-0.5">{starCount}</div>
                        </div>
                    </div>

                    {/* 升级修为进度条 */}
                    {nextLevelInfo && (
                        <div className="mt-3 pt-2.5 border-t border-slate-800/60">
                            <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1">
                                <span>修为晋升进度</span>
                                <span className="font-mono text-indigo-300">
                                    {totalXp} / {nextLevelInfo.xp} XP
                                    <span className="text-slate-500 ml-1.5">(距晋升下阶段差 {xpNeededForNext} XP)</span>
                                </span>
                            </div>
                            <div className="w-full h-1.5 bg-slate-800/80 rounded-full overflow-hidden">
                                <div 
                                    className="h-full bg-gradient-to-r from-indigo-500 via-purple-500 to-amber-400 transition-all duration-700 rounded-full"
                                    style={{ width: `${levelProgressPercent}%` }}
                                />
                            </div>
                        </div>
                    )}
                </section>

                {/* 分页内容渲染 */}
                {activeTab === 'tasks' && (
                    <section className="space-y-4">
                        <div className="flex items-center justify-between">
                            <h3 className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                                <span>📅</span> 今日打卡清单 ({todayDateKey})
                            </h3>
                            <span className="text-[11px] text-slate-400">
                                {dailyMustTotalCount > 0 ? (
                                    dailyMustDoneCount === dailyMustTotalCount ? '🎉 必做任务已全勤达成！' : `必做还剩 ${dailyMustTotalCount - dailyMustDoneCount} 项`
                                ) : (
                                    `进行中任务 ${totalTodayCount} 项`
                                )}
                            </span>
                        </div>

                        {/* 1. 每日必做任务 */}
                        {dailyMustTasks.length > 0 && (
                            <div className="space-y-2">
                                <div className="text-[11px] font-black text-red-400 flex items-center justify-between">
                                    <span className="flex items-center gap-1.5">
                                        <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse"></span>
                                        每日必做任务 ({dailyMustDoneCount}/{dailyMustTasks.length})
                                    </span>
                                    <span className="text-[10px] text-slate-500 font-normal">每天必须打卡</span>
                                </div>
                                {dailyMustTasks.map(t => (
                                    <div
                                        key={t.id}
                                        className={`p-3.5 rounded-2xl border transition-all flex items-center justify-between ${t.isCompleted ? 'bg-slate-900/60 border-emerald-500/30' : 'bg-red-950/20 border-red-500/40 shadow-xs shadow-red-950/40'}`}
                                    >
                                        <div className="flex items-center gap-3 min-w-0">
                                            <span className="text-xl shrink-0">{t.icon || '📌'}</span>
                                            <div className="min-w-0">
                                                <div className={`text-xs font-bold truncate ${t.isCompleted ? 'text-slate-300 line-through opacity-75' : 'text-white'}`}>
                                                    {t.displayName}
                                                </div>
                                                <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-2">
                                                    <span className="text-amber-400">+{t.reward || 0}元宝</span>
                                                    <span className="text-indigo-300">+{t.xpReward || 0}XP</span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="shrink-0">
                                            {t.isCompleted ? (
                                                <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold border border-emerald-500/40 flex items-center gap-1">
                                                    <span>✅</span> 今日已完成
                                                </span>
                                            ) : (
                                                <span className="px-2.5 py-1 rounded-full bg-red-500/20 text-red-300 text-[10px] font-bold border border-red-500/40 animate-pulse">
                                                    ⏳ 今日待打卡
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* 2. 伴读阅读专栏（独立模块） */}
                        {readingTasks.length > 0 && (
                            <div className="space-y-2 pt-1">
                                <div className="text-[11px] font-black text-purple-400 flex items-center justify-between">
                                    <span className="flex items-center gap-1.5">
                                        <span className="w-2 h-2 rounded-full bg-purple-400"></span>
                                        伴读阅读专栏 ({readingTasks.filter(t => t.isCompleted).length}/{readingTasks.length})
                                    </span>
                                    <span className="text-[10px] text-slate-500 font-normal">书香润心灵 · 陪伴成长</span>
                                </div>
                                {readingTasks.map(t => (
                                    <div
                                        key={t.id}
                                        className={`p-3.5 rounded-2xl border transition-all flex items-center justify-between ${t.isCompleted ? 'bg-slate-900/60 border-purple-500/30' : 'bg-purple-950/20 border-purple-500/40 shadow-xs shadow-purple-950/40'}`}
                                    >
                                        <div className="flex items-center gap-3 min-w-0">
                                            <span className="text-xl shrink-0">{t.icon || '📖'}</span>
                                            <div className="min-w-0">
                                                <div className={`text-xs font-bold truncate ${t.isCompleted ? 'text-slate-300' : 'text-purple-100'}`}>
                                                    {t.displayName}
                                                </div>
                                                <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-2">
                                                    <span className="text-amber-400">+{t.reward || 0}元宝</span>
                                                    <span className="text-indigo-300">+{t.xpReward || 0}XP</span>
                                                    <span className="text-purple-300">{t.meter.mode === 'duration' ? '今日' : '进度'} {t.meter.cur}/{t.meter.total} {t.meter.unit}</span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="shrink-0">
                                            {t.isCompleted ? (
                                                <span className="px-2.5 py-1 rounded-full bg-purple-500/20 text-purple-300 text-[10px] font-bold border border-purple-500/40 flex items-center gap-1">
                                                    <span>✅</span> 今日已伴读
                                                </span>
                                            ) : (
                                                <span className="px-2.5 py-1 rounded-full bg-purple-900/30 text-purple-300 text-[10px] font-bold border border-purple-700/50">
                                                    ⏳ 今日待伴读
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* 3. 习惯养成规范（独立模块） */}
                        {habitTasks.length > 0 && (
                            <div className="space-y-2 pt-1">
                                <div className="text-[11px] font-black text-emerald-400 flex items-center justify-between">
                                    <span className="flex items-center gap-1.5">
                                        <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
                                        习惯养成规范 ({habitTasks.filter(t => t.isCompleted).length}/{habitTasks.length})
                                    </span>
                                    <span className="text-[10px] text-slate-500 font-normal">自律好习惯 · 茁壮成长</span>
                                </div>
                                {habitTasks.map(t => (
                                    <div
                                        key={t.id}
                                        className={`p-3.5 rounded-2xl border transition-all flex items-center justify-between ${t.isCompleted ? 'bg-slate-900/60 border-emerald-500/30' : 'bg-emerald-950/20 border-emerald-500/40 shadow-xs shadow-emerald-950/40'}`}
                                    >
                                        <div className="flex items-center gap-3 min-w-0">
                                            <span className="text-xl shrink-0">{t.icon || '🌱'}</span>
                                            <div className="min-w-0">
                                                <div className={`text-xs font-bold truncate ${t.isCompleted ? 'text-slate-300' : 'text-emerald-100'}`}>
                                                    {t.displayName}
                                                </div>
                                                <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-2">
                                                    <span className="text-amber-400">+{t.reward || 0}元宝</span>
                                                    <span className="text-indigo-300">+{t.xpReward || 0}XP</span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="shrink-0">
                                            {t.isCompleted ? (
                                                <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold border border-emerald-500/40 flex items-center gap-1">
                                                    <span>✅</span> 今日已养成
                                                </span>
                                            ) : (
                                                <span className="px-2.5 py-1 rounded-full bg-emerald-900/30 text-emerald-300 text-[10px] font-bold border border-emerald-700/50">
                                                    ⏳ 今日待打卡
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* 4. 每周选做任务 */}
                        {weeklyOptionalTasks.length > 0 && (
                            <div className="space-y-2 pt-1">
                                <div className="text-[11px] font-black text-sky-400 flex items-center justify-between">
                                    <span className="flex items-center gap-1.5">
                                        <span className="w-2 h-2 rounded-full bg-sky-400"></span>
                                        每周选做任务 ({weeklyOptionalTasks.length})
                                    </span>
                                    <span className="text-[10px] text-slate-500 font-normal">周结算考核</span>
                                </div>
                                {weeklyOptionalTasks.map(t => (
                                    <div
                                        key={t.id}
                                        className={`p-3.5 rounded-2xl border transition-all flex items-center justify-between ${t.isCompleted ? 'bg-slate-900/60 border-emerald-500/30' : 'bg-slate-900 border-slate-800'}`}
                                    >
                                        <div className="flex items-center gap-3 min-w-0">
                                            <span className="text-xl shrink-0">{t.icon || '🎯'}</span>
                                            <div className="min-w-0">
                                                <div className={`text-xs font-bold truncate ${t.isCompleted ? 'text-slate-300' : 'text-slate-100'}`}>
                                                    {t.displayName}
                                                </div>
                                                <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-2">
                                                    <span className="text-sky-300">本周已打卡 {t.weekCheckins} / {t.weeklyTarget} 次</span>
                                                    <span>+{t.reward || 0}元宝</span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="shrink-0">
                                            {t.isCompleted ? (
                                                <span className="text-emerald-400 text-xs font-bold">✅ 今日已打卡</span>
                                            ) : (
                                                <span className="text-slate-400 text-xs font-medium">今日未打卡</span>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* 5. 目标按次任务 */}
                        {countTasks.length > 0 && (
                            <div className="space-y-2 pt-1">
                                <div className="text-[11px] font-black text-amber-400 flex items-center justify-between">
                                    <span className="flex items-center gap-1.5">
                                        <span className="w-2 h-2 rounded-full bg-amber-400"></span>
                                        目标按次任务 ({countTasks.length})
                                    </span>
                                    <span className="text-[10px] text-slate-500 font-normal">累计完成满级奖励</span>
                                </div>
                                {countTasks.map(t => (
                                    <div
                                        key={t.id}
                                        className={`p-3.5 rounded-2xl border transition-all flex items-center justify-between ${t.isCompleted ? 'bg-slate-900/60 border-emerald-500/30' : 'bg-slate-900 border-slate-800'}`}
                                    >
                                        <div className="flex items-center gap-3 min-w-0">
                                            <span className="text-xl shrink-0">{t.icon || '📝'}</span>
                                            <div className="min-w-0">
                                                <div className={`text-xs font-bold truncate ${t.isCompleted ? 'text-slate-300' : 'text-slate-100'}`}>
                                                    {t.displayName}
                                                </div>
                                                <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-2">
                                                    <span className="text-amber-300">累计进度 {t.totalCount} / {t.targetCount} 次</span>
                                                    <span>+{t.reward || 0}元宝</span>
                                                </div>
                                            </div>
                                        </div>
                                        <div className="shrink-0">
                                            {t.isCompleted ? (
                                                <span className="text-emerald-400 text-xs font-bold">✅ 今日已打卡</span>
                                            ) : (
                                                <span className="text-slate-400 text-xs font-medium">今日未打卡</span>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}

                        {(!cloudData || (dailyMustTasks.length === 0 && readingTasks.length === 0 && habitTasks.length === 0 && weeklyOptionalTasks.length === 0 && countTasks.length === 0)) && (
                            <div className="bg-indigo-950/40 border border-indigo-500/30 rounded-2xl p-5 text-center space-y-2 mt-2">
                                <div className="text-2xl inline-block">☁️</div>
                                <div className="text-xs font-bold text-amber-300">
                                    {isLoading ? '正在拉取云端打卡数据...' : '暂无进行中的打卡任务'}
                                </div>
                                <p className="text-[11px] text-slate-400 leading-relaxed">
                                    已成功绑定【{operatorRole}的护航手机】！若电脑刚打开或刚修改了任务，请在电脑主程序中点击【保存并退出】以将数据同步上云，然后点击右上角 🔄 刷新。
                                </p>
                            </div>
                        )}
                    </section>
                )}

                {activeTab === 'reward' && (
                    <div className="space-y-4">
                        {/* 顶部分段切换：发红包 VS 发起扣款 */}
                        <div className="grid grid-cols-2 p-1 bg-slate-950/80 rounded-2xl border border-slate-800">
                            <button
                                type="button"
                                onClick={() => setRewardSubTab('packet')}
                                className={`py-2.5 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1.5 cursor-pointer ${rewardSubTab === 'packet' ? 'bg-gradient-to-r from-amber-500 to-yellow-400 text-stone-950 shadow-md shadow-amber-500/20' : 'text-slate-400 hover:text-slate-200'}`}
                            >
                                <span>🧧</span> 派发爱心红包
                            </button>
                            <button
                                type="button"
                                onClick={() => setRewardSubTab('deduct')}
                                className={`py-2.5 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-1.5 cursor-pointer ${rewardSubTab === 'deduct' ? 'bg-gradient-to-r from-rose-600 to-amber-600 text-white shadow-md shadow-rose-600/30' : 'text-slate-400 hover:text-slate-200'}`}
                            >
                                <span>📉</span> 发起账目扣款
                            </button>
                        </div>

                        {rewardSubTab === 'packet' ? (
                            <section className="bg-slate-900 rounded-3xl border border-amber-500/30 p-5 space-y-4 shadow-xl">
                                <div className="flex items-center gap-3 pb-3 border-b border-slate-800">
                                    <div className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-2xl">
                                        🧧
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center justify-between">
                                            <h3 className="text-sm font-black text-amber-300">皇室赏赐 · 金元宝红包</h3>
                                            <span className="text-[11px] text-amber-300 font-bold bg-amber-500/10 px-2 py-0.5 rounded-lg border border-amber-500/20">
                                                结余: {goldBalance} 💰
                                            </span>
                                        </div>
                                        <p className="text-[11px] text-slate-400 mt-0.5">以【{operatorRole}】名义向孩子派送红包，主程序同步后将全屏撒花庆祝！</p>
                                    </div>
                                </div>

                                {/* 快捷金额选择 */}
                                <div>
                                    <label className="block text-xs font-bold text-slate-300 mb-2">赐予金元宝数量</label>
                                    <div className="grid grid-cols-4 gap-2 mb-2">
                                        {['50', '100', '200', '500'].map(amt => (
                                            <button
                                                key={amt}
                                                type="button"
                                                onClick={() => setRedPacketAmount(amt)}
                                                className={`py-2 rounded-xl text-xs font-black border transition-all ${redPacketAmount === amt ? 'bg-amber-500 text-stone-950 border-amber-300 shadow-md shadow-amber-500/30' : 'bg-slate-800 text-amber-200 border-slate-700 hover:bg-slate-700'}`}
                                            >
                                                +{amt} 元宝
                                            </button>
                                        ))}
                                    </div>
                                    <div className="flex items-center gap-2 bg-slate-950/60 p-2.5 rounded-xl border border-slate-800">
                                        <span className="text-xs text-slate-400 shrink-0">自定义金额:</span>
                                        <input
                                            type="number"
                                            min="1"
                                            max="50000"
                                            value={redPacketAmount}
                                            onChange={e => setRedPacketAmount(e.target.value)}
                                            className="w-full bg-transparent text-sm font-bold text-amber-300 outline-none"
                                        />
                                        <span className="text-xs text-amber-400 shrink-0">元宝</span>
                                    </div>
                                </div>

                                {/* 激励寄语 */}
                                <div>
                                    <label className="block text-xs font-bold text-slate-300 mb-2">鼓励寄语或封赏事由</label>
                                    <div className="flex flex-wrap gap-1.5 mb-2">
                                        {RED_PACKET_REASONS.map(r => (
                                            <button
                                                key={r}
                                                type="button"
                                                onClick={() => setRedPacketReason(r)}
                                                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${redPacketReason === r ? 'bg-indigo-600/60 border-indigo-400 text-white' : 'bg-slate-800/80 border-slate-700 text-slate-400 hover:text-slate-200'}`}
                                            >
                                                {r}
                                            </button>
                                        ))}
                                    </div>
                                    <input
                                        type="text"
                                        maxLength={40}
                                        value={redPacketReason}
                                        onChange={e => setRedPacketReason(e.target.value)}
                                        placeholder="如: 今天表现格外专注，继续加油！"
                                        className="w-full bg-slate-950/60 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none focus:border-amber-400"
                                    />
                                </div>

                                <button
                                    type="button"
                                    onClick={handleSendRedPacket}
                                    disabled={isSubmittingPacket}
                                    className="w-full py-3.5 bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-400 hover:from-amber-400 hover:to-yellow-300 text-stone-950 font-black text-sm rounded-2xl shadow-lg shadow-amber-500/25 transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-98 disabled:opacity-50"
                                >
                                    {isSubmittingPacket ? '⏳ 正在赐福中...' : `🧧 赐予【${activeChild}】${redPacketAmount} 金元宝红包`}
                                </button>
                            </section>
                        ) : (
                            <section className="bg-slate-900 rounded-3xl border border-rose-500/40 p-5 space-y-4 shadow-xl">
                                <div className="flex items-center gap-3 pb-3 border-b border-slate-800">
                                    <div className="w-10 h-10 rounded-2xl bg-rose-500/20 border border-rose-400/40 flex items-center justify-center text-2xl">
                                        📉
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center justify-between">
                                            <h3 className="text-sm font-black text-rose-300">账目调整 · 发起扣款</h3>
                                            <span className="text-[11px] text-amber-300 font-bold bg-amber-500/10 px-2 py-0.5 rounded-lg border border-amber-500/20">
                                                结余: {goldBalance} 💰
                                            </span>
                                        </div>
                                        <p className="text-[11px] text-slate-400 mt-0.5">以【{operatorRole}】名义发起扣款，用于违约责任或共同分担家庭支出。主程序将弹窗通告孩子！</p>
                                    </div>
                                </div>

                                {/* 快捷金额选择 */}
                                <div>
                                    <label className="block text-xs font-bold text-slate-300 mb-2">扣减金元宝数量</label>
                                    <div className="grid grid-cols-4 gap-2 mb-2">
                                        {['20', '50', '100', '200'].map(amt => (
                                            <button
                                                key={amt}
                                                type="button"
                                                onClick={() => setDeductAmount(amt)}
                                                className={`py-2 rounded-xl text-xs font-black border transition-all ${deductAmount === amt ? 'bg-rose-600 text-white border-rose-400 shadow-md shadow-rose-600/30' : 'bg-slate-800 text-rose-200 border-slate-700 hover:bg-slate-700'}`}
                                            >
                                                -{amt} 元宝
                                            </button>
                                        ))}
                                    </div>
                                    <div className="flex items-center gap-2 bg-slate-950/60 p-2.5 rounded-xl border border-slate-800">
                                        <span className="text-xs text-slate-400 shrink-0">自定义扣款金额:</span>
                                        <input
                                            type="number"
                                            min="1"
                                            max="50000"
                                            value={deductAmount}
                                            onChange={e => setDeductAmount(e.target.value)}
                                            className="w-full bg-transparent text-sm font-bold text-rose-300 outline-none font-mono"
                                        />
                                        <span className="text-xs text-rose-400 shrink-0">元宝</span>
                                    </div>
                                </div>

                                {/* 扣款事由 */}
                                <div>
                                    <label className="block text-xs font-bold text-slate-300 mb-2">扣款事由或分担说明</label>
                                    <div className="flex flex-wrap gap-1.5 mb-2">
                                        {DEDUCT_REASONS.map(r => (
                                            <button
                                                key={r}
                                                type="button"
                                                onClick={() => setDeductReason(r)}
                                                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${deductReason === r ? 'bg-rose-600/80 border-rose-400 text-white' : 'bg-slate-800/80 border-slate-700 text-slate-400 hover:text-slate-200'}`}
                                            >
                                                {r}
                                            </button>
                                        ))}
                                    </div>
                                    <input
                                        type="text"
                                        maxLength={40}
                                        value={deductReason}
                                        onChange={e => setDeductReason(e.target.value)}
                                        placeholder="如: 共同分担家庭支出、违约责任扣除..."
                                        className="w-full bg-slate-950/60 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none focus:border-rose-400"
                                    />
                                </div>

                                <div className="text-[11px] text-slate-400 bg-rose-950/30 border border-rose-500/20 rounded-xl p-2.5 leading-relaxed">
                                    💡 <b>成长提示：</b>扣除金元宝会如实记录在孩子的财富账本中，不会减少孩子的等级经验(XP)。电脑主程序在下一次同步时会自动弹窗提醒孩子。
                                </div>

                                <button
                                    type="button"
                                    onClick={handleSendDeduction}
                                    disabled={isSubmittingDeduct}
                                    className="w-full py-3.5 bg-gradient-to-r from-rose-600 via-rose-500 to-amber-600 hover:from-rose-500 hover:to-amber-500 text-white font-black text-sm rounded-2xl shadow-lg shadow-rose-900/30 transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-98 disabled:opacity-50"
                                >
                                    {isSubmittingDeduct ? '⏳ 正在提交中...' : `📉 扣除【${activeChild}】${deductAmount} 金元宝`}
                                </button>
                            </section>
                        )}
                    </div>
                )}

                {activeTab === 'wheel' && (
                    <div className="space-y-4">
                        {/* 仙缘转盘赏赐卡片 */}
                        <section className="bg-slate-900 rounded-3xl border border-indigo-500/30 p-5 space-y-4 shadow-xl">
                            <div className="flex items-center gap-3 pb-3 border-b border-slate-800">
                                <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-2xl">
                                    🎡
                                </div>
                                <div>
                                    <h3 className="text-sm font-black text-indigo-300">仙缘嘉奖 · 额外转盘机会</h3>
                                    <p className="text-[11px] text-slate-400">奖励孩子一次幸运大转盘机会，主程序将自动唤醒抽奖！</p>
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2.5">
                                <button
                                    type="button"
                                    onClick={() => setSelectedWheelType('gold')}
                                    className={`p-3.5 rounded-2xl border text-left transition-all ${selectedWheelType === 'gold' ? 'bg-amber-500/20 border-amber-400 text-amber-200 shadow-md shadow-amber-500/20' : 'bg-slate-800/80 border-slate-700 text-slate-300'}`}
                                >
                                    <div className="text-2xl mb-1">🌟</div>
                                    <div className="text-xs font-black">金元宝大转盘</div>
                                    <div className="text-[10px] text-slate-400 mt-0.5">有机会抽取海量元宝</div>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSelectedWheelType('xp')}
                                    className={`p-3.5 rounded-2xl border text-left transition-all ${selectedWheelType === 'xp' ? 'bg-indigo-500/20 border-indigo-400 text-indigo-200 shadow-md shadow-indigo-500/20' : 'bg-slate-800/80 border-slate-700 text-slate-300'}`}
                                >
                                    <div className="text-2xl mb-1">⚡</div>
                                    <div className="text-xs font-black">经验XP大转盘</div>
                                    <div className="text-[10px] text-slate-400 mt-0.5">助力飞速突破境界</div>
                                </button>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-300 mb-1.5">奖励事由</label>
                                <div className="flex flex-wrap gap-1 mb-2">
                                    {EXTRA_WHEEL_REASONS.map(r => (
                                        <button
                                            key={r}
                                            type="button"
                                            onClick={() => setWheelReason(r)}
                                            className={`px-2 py-0.5 rounded text-[10px] border transition-colors ${wheelReason === r ? 'bg-indigo-600 border-indigo-400 text-white' : 'bg-slate-800 border-slate-700 text-slate-400'}`}
                                        >
                                            {r}
                                        </button>
                                    ))}
                                </div>
                                <input
                                    type="text"
                                    value={wheelReason}
                                    onChange={e => setWheelReason(e.target.value)}
                                    placeholder="输入奖励理由"
                                    className="w-full bg-slate-950/60 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none"
                                />
                            </div>

                            <button
                                type="button"
                                onClick={handleRewardWheel}
                                disabled={isSubmittingWheel}
                                className="w-full py-3 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs rounded-xl shadow-md shadow-indigo-600/30 transition-all flex items-center justify-center gap-1.5 active:scale-98 disabled:opacity-50"
                            >
                                {isSubmittingWheel ? '⏳ 正在派发中...' : `🎁 赐予【${activeChild}】1次额外${selectedWheelType === 'xp' ? 'XP' : '金'}转盘`}
                            </button>
                        </section>

                        {/* 戒律惩戒卡片 */}
                        <section className="bg-slate-900 rounded-3xl border border-red-500/40 p-5 space-y-4 shadow-xl">
                            <div className="flex items-center gap-3 pb-3 border-b border-slate-800">
                                <div className="w-10 h-10 rounded-2xl bg-red-500/20 border border-red-400/40 flex items-center justify-center text-2xl">
                                    💀
                                </div>
                                <div>
                                    <h3 className="text-sm font-black text-red-400">戒律惩处 · 邪恶转盘</h3>
                                    <p className="text-[11px] text-slate-400">对严重违规或拖延进行警戒，主程序将强制触发全屏惩罚！</p>
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-300 mb-1.5">违规事由</label>
                                <div className="flex flex-wrap gap-1 mb-2">
                                    {EVIL_WHEEL_REASONS.map(r => (
                                        <button
                                            key={r}
                                            type="button"
                                            onClick={() => setEvilReason(r)}
                                            className={`px-2 py-0.5 rounded text-[10px] border transition-colors ${evilReason === r ? 'bg-red-950/80 border-red-500 text-red-200' : 'bg-slate-800 border-slate-700 text-slate-400'}`}
                                        >
                                            {r}
                                        </button>
                                    ))}
                                </div>
                                <input
                                    type="text"
                                    value={evilReason}
                                    onChange={e => setEvilReason(e.target.value)}
                                    placeholder="输入惩戒理由"
                                    className="w-full bg-slate-950/60 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none"
                                />
                            </div>

                            <button
                                type="button"
                                onClick={() => setShowEvilConfirm(true)}
                                className="w-full py-3 bg-red-600/90 hover:bg-red-600 text-white font-bold text-xs rounded-xl shadow-md shadow-red-600/30 transition-all flex items-center justify-center gap-1.5 active:scale-98"
                            >
                                <span>🚨</span> 下达惩戒敕令 (触发邪恶转盘)
                            </button>
                        </section>
                    </div>
                )}

                {activeTab === 'oracle' && (
                    <section className="bg-slate-900 rounded-3xl border border-amber-500/30 p-5 space-y-4 shadow-xl">
                        <div className="flex items-center gap-3 pb-3 border-b border-slate-800">
                            <div className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-2xl">
                                🪶
                            </div>
                            <div>
                                <h3 className="text-sm font-black text-amber-300">甲骨传书 · 慈亲寄语</h3>
                                <p className="text-[11px] text-slate-400">免消耗游戏道具，家长拥有无限留言特权，流传 24 小时！</p>
                            </div>
                        </div>

                        <div>
                            <label className="block text-xs font-bold text-slate-300 mb-2">选择或输入寄语 (30字以内)</label>
                            <div className="space-y-1.5 mb-2.5">
                                {ORACLE_PRESETS.map(p => (
                                    <button
                                        key={p}
                                        type="button"
                                        onClick={() => setOracleText(p)}
                                        className="w-full text-left p-2 rounded-xl bg-slate-800/70 border border-slate-700/60 text-xs text-slate-300 hover:bg-slate-800 transition-colors truncate"
                                    >
                                        💬 {p}
                                    </button>
                                ))}
                            </div>
                            <textarea
                                rows={3}
                                maxLength={32}
                                value={oracleText}
                                onChange={e => setOracleText(e.target.value)}
                                placeholder="输入您对孩子的鼓励或提醒..."
                                className="w-full bg-slate-950/60 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 outline-none focus:border-amber-400"
                            />
                            <div className="text-right text-[10px] text-slate-500 mt-1">
                                {oracleText.length} / 32 字
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={handleCarveOracle}
                            disabled={isSubmittingOracle}
                            className="w-full py-3 bg-gradient-to-r from-amber-600 to-amber-500 hover:from-amber-500 hover:to-yellow-500 text-stone-950 font-black text-xs rounded-xl shadow-md shadow-amber-500/20 transition-all flex items-center justify-center gap-1.5 active:scale-98 disabled:opacity-50"
                        >
                            {isSubmittingOracle ? '⏳ 正在刻录中...' : `🪶 以【${operatorRole}】名义刻录并奉上展台`}
                        </button>

                        {/* 当前活跃传书一览 */}
                        <div className="pt-2 border-t border-slate-800 space-y-2">
                            <div className="text-[11px] font-bold text-slate-400 flex items-center justify-between">
                                <span>📜 当前展台流转中的卜辞 ({oracleMessages.length} 卷)</span>
                            </div>
                            {oracleMessages.length === 0 ? (
                                <div className="text-center py-4 text-xs text-slate-500">
                                    展台暂无流传卜辞，快刻下您的第一卷寄语吧！
                                </div>
                            ) : (
                                <div className="space-y-2 max-h-48 overflow-y-auto no-scrollbar">
                                    {oracleMessages.map(msg => (
                                        <div key={msg.id} className="p-2.5 rounded-xl bg-slate-950/50 border border-amber-900/30 flex items-center justify-between gap-2">
                                            <div className="min-w-0">
                                                <div className="text-xs font-bold text-amber-200 truncate">
                                                    {msg.text}
                                                </div>
                                                <div className="text-[10px] text-slate-500 mt-0.5">
                                                    作者: <b className="text-amber-400">{msg.author}</b> · {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-1.5 shrink-0">
                                                {msg.isParent && (
                                                    <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold border border-amber-500/30">
                                                        👑 慈亲
                                                    </span>
                                                )}
                                                {msg.author === operatorRole && (
                                                    <button
                                                        type="button"
                                                        title="撤回此条寄语"
                                                        onClick={() => handleDeleteOracle(msg.id)}
                                                        className="p-1 rounded-lg text-rose-400 hover:text-rose-300 hover:bg-rose-950/60 transition-colors text-xs cursor-pointer"
                                                    >
                                                        🗑️
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </section>
                )}

                {activeTab === 'activity' && (
                    <section className="bg-slate-900 rounded-3xl border border-slate-800 p-5 space-y-3 shadow-xl">
                        <div className="flex items-center justify-between pb-2 border-b border-slate-800">
                            <h3 className="text-xs font-black text-slate-300 flex items-center gap-1.5">
                                <span>📜</span> 家长赏罚与指令足迹
                            </h3>
                            <span className="text-[10px] text-slate-500">最近 20 条记录</span>
                        </div>

                        {parentActions.length === 0 ? (
                            <div className="text-center py-8 text-xs text-slate-500">
                                暂无操作记录，快去发个红包或转盘奖励吧！
                            </div>
                        ) : (
                            <div className="space-y-2 max-h-96 overflow-y-auto no-scrollbar">
                                {parentActions.map(act => (
                                    <div key={act.id} className="p-3 rounded-2xl bg-slate-950/60 border border-slate-800 flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2.5 min-w-0">
                                            <span className="text-xl shrink-0">
                                                {act.type === 'red_packet' ? '🧧' : act.type === 'deduction' ? '📉' : act.type === 'extra_wheel' ? '🎡' : '💀'}
                                            </span>
                                            <div className="min-w-0">
                                                <div className="text-xs font-bold text-slate-200 truncate">
                                                    【{act.operatorRole}】
                                                    {act.type === 'red_packet' ? `赐予 ${act.amount} 金元宝红包` :
                                                     act.type === 'deduction' ? `扣除 ${act.amount} 金元宝` :
                                                     act.type === 'extra_wheel' ? `奖励 ${act.wheelType === 'xp' ? 'XP' : '金'}转盘 x1` :
                                                     `发起邪恶转盘惩罚`}
                                                </div>
                                                <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                                                    对象: {act.targetChild || '孩子'} · {act.reason || '无理由'} · {new Date(act.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="shrink-0 text-right">
                                            {act.status === 'claimed' ? (
                                                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold border border-emerald-500/30">
                                                    已接收入账 ✅
                                                </span>
                                            ) : act.status === 'rejected_unauthorized' ? (
                                                <span className="px-2 py-0.5 rounded-full bg-red-500/20 text-red-300 text-[10px] font-bold border border-red-500/30">
                                                    未授权拦截 ⛔
                                                </span>
                                            ) : (
                                                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-bold border border-amber-500/30 animate-pulse">
                                                    待主程序同步 ⏳
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </section>
                )}
            </main>

            {/* 邪恶转盘二次确认弹窗 */}
            {showEvilConfirm && (
                <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-slate-900 border-2 border-red-500/60 rounded-3xl p-6 max-w-sm w-full text-center space-y-4 shadow-2xl">
                        <div className="w-16 h-16 mx-auto rounded-2xl bg-red-500/20 border border-red-500/40 flex items-center justify-center text-3xl">
                            🚨
                        </div>
                        <h3 className="text-base font-black text-red-400">严肃警示：确认下达邪恶惩罚？</h3>
                        <p className="text-xs text-slate-300 leading-relaxed">
                            您将以【<b>{operatorRole}</b>】的身份对【<b>{activeChild}</b>】施加惩戒！<br />
                            事由：<span className="text-red-300 font-bold">{evilReason}</span><br />
                            主程序在下一次同步时将强制弹出全屏血色骷髅转盘，不可绕过！
                        </p>
                        <div className="grid grid-cols-2 gap-2 pt-2">
                            <button
                                type="button"
                                onClick={() => setShowEvilConfirm(false)}
                                className="py-2.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-bold hover:bg-slate-700"
                            >
                                我再想想
                            </button>
                            <button
                                type="button"
                                onClick={handleExecuteEvil}
                                disabled={isSubmittingEvil}
                                className="py-2.5 rounded-xl bg-red-600 text-white text-xs font-bold hover:bg-red-500 shadow-md shadow-red-600/40"
                            >
                                {isSubmittingEvil ? '⏳ 下达中...' : '确认执行惩罚'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* 设备与身份抽屉 */}
            {showDeviceDrawer && (
                <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
                    <div className="bg-slate-900 border-t sm:border border-slate-700 rounded-t-3xl sm:rounded-3xl p-6 max-w-sm w-full space-y-4 shadow-2xl">
                        <div className="flex items-center justify-between pb-2 border-b border-slate-800">
                            <h3 className="text-sm font-bold text-white flex items-center gap-1.5">
                                <span>📱</span> 当前手机绑定信息
                            </h3>
                            <button
                                type="button"
                                onClick={() => setShowDeviceDrawer(false)}
                                className="text-slate-400 hover:text-white p-1"
                            >
                                ✕
                            </button>
                        </div>

                        <div className="space-y-2 text-xs">
                            <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 space-y-1">
                                <div className="text-slate-400">设备标识 (Device ID):</div>
                                <div className="font-mono text-indigo-300 break-all">{deviceId}</div>
                            </div>
                            <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 space-y-1">
                                <div className="text-slate-400">家庭同步码 (Sync Code):</div>
                                <div className="font-mono text-amber-300">{syncCode}</div>
                            </div>
                        </div>

                        {/* 切换身份 */}
                        <div>
                            <label className="block text-xs font-bold text-slate-300 mb-1.5">切换身份角色</label>
                            <div className="grid grid-cols-3 gap-2">
                                {['爸爸', '妈妈', '长辈'].map(r => (
                                    <button
                                        key={r}
                                        type="button"
                                        onClick={() => {
                                            setOperatorRole(r);
                                            localStorage.setItem('parent_role', r);
                                            showToast('info', `已切换身份为【${r}】`);
                                        }}
                                        className={`py-2 text-xs font-bold rounded-xl border transition-all ${operatorRole === r ? 'bg-indigo-600 border-indigo-400 text-white' : 'bg-slate-800 border-slate-700 text-slate-300'}`}
                                    >
                                        {r === '爸爸' ? '👑 爸爸' : r === '妈妈' ? '🌸 妈妈' : '👴 长辈'}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* 以后如何快捷进入指南 */}
                        <div className="bg-indigo-950/40 border border-indigo-500/30 rounded-2xl p-3.5 space-y-2 text-xs">
                            <div className="font-bold text-indigo-300 flex items-center gap-1.5">
                                <span>📌</span> 以后从哪里进入？
                            </div>
                            <ul className="text-[11px] text-slate-300 space-y-1.5 list-disc list-inside leading-relaxed">
                                <li><b>添加到手机桌面（强烈推荐）</b>：点击微信右上角【···】选择【添加到桌面】（iOS Safari 点击分享【添加到主屏幕】），即可像独立 App 一样一键打开。</li>
                                <li><b>微信浮窗 / 收藏</b>：点击右上角【···】选择【浮窗】或【收藏】，随时在微信中唤出。</li>
                                <li><b>直接保存网址</b>：<span className="font-mono text-amber-300 select-all">{verificationPageUrl('parent.html')}</span>（已自动记住本机，打开即登入）。</li>
                            </ul>
                        </div>

                        <button
                            type="button"
                            onClick={async () => {
                                if (window.confirm('确定要解除本手机的绑定吗？解除后需重新扫码或输入密码登录。')) {
                                    const currentCode = syncCode || localStorage.getItem('parent_sync_code');
                                    const currentDevId = deviceId;

                                    try {
                                        if(currentCode&&deviceAccess.required(currentCode)){
                                            await deviceAccess.revokeSelf(currentCode,'parent');
                                        }else if (currentCode) {
                                            const resp=await fetchParentCloud(currentCode);
                                            if(!resp.ok)throw new Error('云端暂时无法确认解绑，请稍后重试。');
                                            const latest=await resp.json();
                                            const auth=JSON.parse(latest.app_authorized_parents_v1||'{}');
                                            await updateSyncKeys(currentCode,latest,{app_authorized_parents_v1:JSON.stringify({...auth,
                                                devices:(auth.devices||[]).filter(d=>d.deviceId!==currentDevId),
                                                revokedDevices:{...(auth.revokedDevices||{}),[currentDevId]:Date.now()}
                                            })},parentTransport(currentCode));
                                        }
                                        localStorage.removeItem('parent_sync_code');localStorage.removeItem('parent_pair_token');
                                        localStorage.removeItem('parent_is_bound');setSyncCode('');setIsBound(false);setShowDeviceDrawer(false);
                                    } catch(error) {showToast('error',error.message);return;}
                                    showToast('info', '已成功解除本设备绑定');
                                }
                            }}
                            className="w-full py-2.5 bg-red-950/80 border border-red-500/40 text-red-300 text-xs font-bold rounded-xl hover:bg-red-900/60"
                        >
                            解除本设备绑定并退出
                        </button>
                    </div>
                </div>
            )}

            {/* 底部导航栏 */}
            <nav className="fixed bottom-0 inset-x-0 bg-slate-900/95 backdrop-blur-md border-t border-slate-800 z-40 max-w-lg mx-auto">
                <div className="grid grid-cols-5 py-2">
                    <button
                        type="button"
                        data-tab="tasks"
                        onClick={() => setActiveTab('tasks')}
                        className={`flex flex-col items-center gap-1 py-1 transition-colors ${activeTab === 'tasks' ? 'text-amber-400 font-bold' : 'text-slate-400 hover:text-slate-200'}`}
                    >
                        <span className="text-base">📋</span>
                        <span className="text-[10px]">今日打卡</span>
                    </button>
                    <button
                        type="button"
                        data-tab="reward"
                        onClick={() => setActiveTab('reward')}
                        className={`flex flex-col items-center gap-1 py-1 transition-colors ${activeTab === 'reward' ? 'text-amber-400 font-bold' : 'text-slate-400 hover:text-slate-200'}`}
                    >
                        <span className="text-base">🧧</span>
                        <span className="text-[10px]">红包/扣款</span>
                    </button>
                    <button
                        type="button"
                        data-tab="wheel"
                        onClick={() => setActiveTab('wheel')}
                        className={`flex flex-col items-center gap-1 py-1 transition-colors ${activeTab === 'wheel' ? 'text-amber-400 font-bold' : 'text-slate-400 hover:text-slate-200'}`}
                    >
                        <span className="text-base">🎡</span>
                        <span className="text-[10px]">赏罚殿</span>
                    </button>
                    <button
                        type="button"
                        data-tab="oracle"
                        onClick={() => setActiveTab('oracle')}
                        className={`flex flex-col items-center gap-1 py-1 transition-colors ${activeTab === 'oracle' ? 'text-amber-400 font-bold' : 'text-slate-400 hover:text-slate-200'}`}
                    >
                        <span className="text-base">🪶</span>
                        <span className="text-[10px]">甲骨留言</span>
                    </button>
                    <button
                        type="button"
                        data-tab="activity"
                        onClick={() => setActiveTab('activity')}
                        className={`flex flex-col items-center gap-1 py-1 transition-colors ${activeTab === 'activity' ? 'text-amber-400 font-bold' : 'text-slate-400 hover:text-slate-200'}`}
                    >
                        <span className="text-base">📜</span>
                        <span className="text-[10px]">足迹</span>
                    </button>
                </div>
            </nav>

            {/* 统一轻量级 Toast 提示 */}
            {toast.show && (
                <div className={`fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl shadow-xl text-xs font-bold border backdrop-blur-md animate-in fade-in slide-in-from-top-3 duration-200 max-w-xs text-center ${toast.type === 'success' ? 'bg-emerald-950/90 border-emerald-500/50 text-emerald-200' : toast.type === 'error' ? 'bg-red-950/90 border-red-500/50 text-red-200' : toast.type === 'warning' ? 'bg-amber-950/90 border-amber-500/50 text-amber-200' : 'bg-indigo-950/90 border-indigo-500/50 text-indigo-200'}`}>
                    {toast.message}
                </div>
            )}
        </div>
    );
};

// 顶级渲染异常守护边界
class ParentErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, error: null };
    }
    static getDerivedStateFromError(error) {
        return { hasError: true, error };
    }
    componentDidCatch(error, errorInfo) {
        console.error('ParentApp runtime crash prevented:', error, errorInfo);
    }
    render() {
        if (this.state.hasError) {
            return (
                <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center items-center p-6 text-center">
                    <div className="w-16 h-16 rounded-2xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-3xl mb-4 shadow-lg">
                        🛡️
                    </div>
                    <h2 className="text-base font-bold text-white mb-2">家长督学护航台</h2>
                    <p className="text-xs text-slate-400 max-w-sm mb-5 leading-relaxed">
                        数据渲染时遭遇异常：{this.state.error?.message || '未知错误'}<br />
                        已为您安全拦截，请点击下方按钮重新加载。
                    </p>
                    <div className="flex gap-3">
                        <button
                            type="button"
                            onClick={() => window.location.reload()}
                            className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl active:scale-95 transition-all shadow-md shadow-indigo-600/30 cursor-pointer"
                        >
                            🔄 重新加载页面
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                localStorage.removeItem('parent_sync_code');
                                localStorage.removeItem('parent_pair_token');
                                localStorage.removeItem('parent_is_bound');
                                window.location.href = window.location.pathname;
                            }}
                            className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold rounded-xl active:scale-95 transition-all cursor-pointer"
                        >
                            重新扫码绑定
                        </button>
                    </div>
                </div>
            );
        }
        return this.props.children;
    }
}

// 挂载 React 根节点
const rootElement = document.getElementById('root');
if (rootElement) {
    ReactDOM.createRoot(rootElement).render(
        <ParentErrorBoundary>
            <ParentApp />
        </ParentErrorBoundary>
    );
}


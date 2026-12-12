import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getFirestore, doc, setDoc, getDoc, collection, addDoc, query, orderBy, onSnapshot, serverTimestamp, deleteDoc, getDocs, updateDoc, increment, runTransaction } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

const firebaseConfig = {
    apiKey: "AIzaSyA2s5LbOPthYRzZeO6qNG-av-y0U7B7pQI",
    authDomain: "mody-chat-624dd.firebaseapp.com",
    projectId: "mody-chat-624dd",
    storageBucket: "mody-chat-624dd.firebasestorage.app",
    messagingSenderId: "244044755882",
    appId: "1:244044755882:web:bf3fc7e21942a3dc9c71d3",
    measurementId: "G-52Y1MLK9Q3"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

let currentUserData = null;
let selectedChatTarget = null;
let unsubscribeMessages = null;
let unsubscribeTyping = null;
let unsubscribeCalls = null;
let unsubscribeActiveCallDoc = null;
let unsubscribeCandidates = null;
let allUsers = [];
let allGroups = [];
let chatMetadata = {};
let heartbeatInterval = null;
let selectedAvatarUrl = "https://cdn-icons-png.flaticon.com/512/149/149071.png";

let replyingToMessage = null;
let typingTimeout = null;
let isCurrentlyTyping = false;
let isSendingMessage = false;
const QUICK_EMOJIS = ['👍', '❤️', '😂', '🔥', '😮', '👏'];
const STICKERS = ['🥳', '😎', '🤩', '🫶', '🫡', '🎉', '🔥', '💯', '☕', '⚽', '👑', '🤗'];

const OFFLINE_REPLY_RULES = [
    {
        keywords: ['فينك', 'موجود', 'عامل ايه', 'ازيك', 'اخبارك', 'رد'],
        replies: [
            "يا هلا بيك 🌟! أنا مش موجود دلوقتي، سيب رسالتك هنا وهرد عليك أول ما أرجع.",
            "أهلاً بيك 😎! وصلتني رسالتك، وهتابعها معاك أول ما أكون متاح."
        ]
    },
    {
        keywords: ['سلام', 'اهلا', 'مرحبا', 'هاي'],
        replies: [
            "يا هلا بيك 🌟! لو عندك تفاصيل زيادة اكتبها هنا وهظبطها معاك.",
            "أهلاً بيك ✨! رسالتك محفوظة وهرد عليك في أقرب وقت."
        ]
    },
    {
        keywords: ['مشكلة', 'مساعدة', 'سؤال', 'شرح', 'ازاي'],
        replies: [
            "وصلت رسالتك تمام ✅😎! خليك متابع وهتوصلك الإجابة قريب.",
            "فكرتك واضحة 💡! اكتب باقي التفاصيل هنا عشان تبقى جاهزة أول ما أفتح."
        ]
    }
];

const OFFLINE_FALLBACK_REPLIES = [
    "وصلت رسالتك تمام ✅😎! خليك متابع وهتوصلك الإجابة قريب.",
    "يا هلا بيك 🌟! لو عندك تفاصيل زيادة اكتبها هنا وهظبطها معاك."
];

function getOfflineAutoReplyText(incomingText = '') {
    const text = String(incomingText || '').trim().toLowerCase();
    for (const rule of OFFLINE_REPLY_RULES) {
        if (rule.keywords.some(k => text.includes(k.toLowerCase()))) {
            return rule.replies[Math.floor(Math.random() * rule.replies.length)];
        }
    }
    return OFFLINE_FALLBACK_REPLIES[Math.floor(Math.random() * OFFLINE_FALLBACK_REPLIES.length)];
}

async function triggerOfflineAssistantReply(chatId, targetUser, incomingText) {
    const liveTarget = allUsers.find(u => u.uid === targetUser?.uid) || targetUser;
    if (!chatId || !liveTarget || liveTarget.isGroup || liveTarget.online) return;

    try {
        const replyText = getOfflineAutoReplyText(incomingText);
        await addDoc(collection(db, "chats", chatId, "messages"), {
            senderId: liveTarget.uid,
            senderName: liveTarget.name || 'مستخدم',
            text: replyText,
            type: 'text',
            createdAt: serverTimestamp(),
            read: false,
            deleted: false,
            edited: false,
            replyTo: null,
            reactions: {}
        });

        await setDoc(doc(db, "chats", chatId), {
            lastMessageTime: Date.now(),
            lastMessageText: replyText
        }, { merge: true });
    } catch (e) {}
}

let peerConnection = null;
let localStream = null;
let activeCallId = null;
let incomingCallData = null;
let isMicMuted = false;
let isCamOff = false;
let remoteCandidatesQueue = [];
let hasRemoteDescription = false;

const rtcConfig = {
    iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" }
    ]
};

const authScreen = document.getElementById('auth-screen');
const mainScreen = document.getElementById('main-screen');
const fastLoginBtn = document.getElementById('fast-login-btn');

function normalizeUsernameKey(name = '') {
    return encodeURIComponent(
        String(name || '').trim().toLowerCase().replace(/\s+/g, ' ')
    );
}

function escapeHTML(str = '') {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function getUserNameById(uid) {
    if (currentUserData && uid === currentUserData.uid) return `${currentUserData.name} (أنت)`;
    const found = allUsers.find(u => u.uid === uid);
    return found ? found.name : uid;
}

document.querySelectorAll('#avatar-picker .avatar-card').forEach(card => {
    card.onclick = () => {
        document.querySelectorAll('#avatar-picker .avatar-card').forEach(el => el.classList.remove('selected'));
        card.classList.add('selected');
        selectedAvatarUrl = card.dataset.url;
    };
});
function clearLocalSessionAndShowAuth() {
    if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
    }
    if (unsubscribeCalls) {
        unsubscribeCalls();
        unsubscribeCalls = null;
    }
    currentUserData = null;
    selectedChatTarget = null;
    try {
        localStorage.removeItem('mody_chat_uid');
        localStorage.removeItem('mody_chat_profile');
    } catch (e) {}
    mainScreen.classList.add('hidden');
    authScreen.classList.remove('hidden');
}

window.addEventListener('DOMContentLoaded', async () => {
    try {
        const savedProfile = localStorage.getItem('mody_chat_profile');
        const parsedProfile = savedProfile ? JSON.parse(savedProfile) : null;
        const savedUid = parsedProfile?.uid || localStorage.getItem('mody_chat_uid');

        if (savedUid) {
            currentUserData = parsedProfile || {
                uid: savedUid,
                name: 'مستخدم',
                photoURL: selectedAvatarUrl,
                online: true,
                lastSeen: Date.now()
            };
            initApp();

            try {
                const userSnap = await getDoc(doc(db, "users", savedUid));
                if (userSnap.exists()) {
                    currentUserData = { ...currentUserData, ...userSnap.data(), online: true, lastSeen: Date.now() };
                    localStorage.setItem('mody_chat_uid', currentUserData.uid);
                    localStorage.setItem('mody_chat_profile', JSON.stringify(currentUserData));
                    document.getElementById('my-name').textContent = currentUserData.name || 'مستخدم';
                    document.getElementById('my-avatar').src = currentUserData.photoURL || selectedAvatarUrl;
                    startHeartbeat();
                } else {
                    clearLocalSessionAndShowAuth();
                }
            } catch (e) {
                startHeartbeat();
            }
        }
    } catch (e) {}

    if (window.Notification && Notification.permission === "default") {
        Notification.requestPermission().catch(() => {});
    }
});

function startHeartbeat() {
    if (!currentUserData?.uid) return;

    const checkAndUpdatePresence = async () => {
        if (!currentUserData?.uid) return;
        try {
            const userRef = doc(db, "users", currentUserData.uid);
            const snap = await getDoc(userRef);

            if (!snap.exists()) {
                clearLocalSessionAndShowAuth();
                return;
            }

            await setDoc(userRef, {
                uid: currentUserData.uid,
                name: currentUserData.name,
                photoURL: currentUserData.photoURL,
                online: true,
                lastSeen: Date.now()
            }, { merge: true });
        } catch (e) {}
    };

    checkAndUpdatePresence();
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    heartbeatInterval = setInterval(checkAndUpdatePresence, 5000);
}

async function setOffline() {
    if (!currentUserData?.uid) return;
    const uid = currentUserData.uid;
    if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
    }
    try {
        const snap = await getDoc(doc(db, "users", uid));
        if (snap.exists()) {
            await setDoc(doc(db, "users", uid), { online: false, lastSeen: 0 }, { merge: true });
        }
    } catch (e) {}
}

window.addEventListener('beforeunload', () => {
    if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
    }
});

async function handleInstantLogin() {
    const nameInput = document.getElementById('reg-name');
    const name = nameInput?.value.trim() || '';
    if (!name) {
        alert('يرجى كتابة اسمك أولاً.');
        nameInput?.focus();
        return;
    }

    const nameKey = normalizeUsernameKey(name);
    const uid = 'user_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
    const newUserObj = {
        uid,
        name,
        nameKey,
        photoURL: selectedAvatarUrl,
        online: true,
        lastSeen: Date.now(),
        createdAt: Date.now()
    };

    try {
        const usernameRef = doc(db, "usernames", nameKey);
        const userRef = doc(db, "users", uid);

        await runTransaction(db, async (transaction) => {
            const existing = await transaction.get(usernameRef);
            if (existing.exists()) {
                throw new Error("NAME_TAKEN");
            }
            transaction.set(usernameRef, {
                uid,
                name,
                reservedAt: Date.now()
            });
            transaction.set(userRef, newUserObj, { merge: true });
        });

        currentUserData = newUserObj;
        try {
            localStorage.setItem('mody_chat_uid', uid);
            localStorage.setItem('mody_chat_profile', JSON.stringify(currentUserData));
        } catch (e) {}

        initApp();
        startHeartbeat();
    } catch (err) {
        if (err.message === "NAME_TAKEN") {
            alert('⛔ هذا الاسم محجوز لحساب آخر ولا يمكن الدخول به إلا بعد حذفه نهائياً!');
        } else {
            alert('تعذر تسجيل الاسم الآن: ' + err.message);
        }
    }
}

fastLoginBtn.onclick = handleInstantLogin;
document.getElementById('reg-name').onkeypress = (e) => {
    if (e.key === 'Enter') handleInstantLogin();
};

function initApp() {
    if (!currentUserData) return;
    document.getElementById('my-name').textContent = currentUserData.name || 'مستخدم';
    document.getElementById('my-avatar').src = currentUserData.photoURL || selectedAvatarUrl;
    authScreen.classList.add('hidden');
    mainScreen.classList.remove('hidden');
    renderStickerPicker();
    loadUsersAndGroups();
    listenForIncomingCalls();
    updateSidebarList();
}

const menuDotsBtn = document.getElementById('menu-dots-btn');
const dropdownMenu = document.getElementById('dropdown-menu');

menuDotsBtn.onclick = (e) => {
    e.stopPropagation();
    dropdownMenu.classList.toggle('show');
};
window.addEventListener('click', () => dropdownMenu.classList.remove('show'));

const guideModal = document.getElementById('guide-modal');
function openGuideModal() {
    dropdownMenu.classList.remove('show');
    guideModal.classList.remove('hidden');
}
document.getElementById('open-guide-btn').onclick = openGuideModal;
document.getElementById('menu-open-guide').onclick = openGuideModal;
document.getElementById('welcome-guide-btn').onclick = openGuideModal;
document.getElementById('close-guide-btn').onclick = () => guideModal.classList.add('hidden');

document.getElementById('dropdown-delete-account').onclick = async () => {
    dropdownMenu.classList.remove('show');
    if (!currentUserData?.uid) return;
    if (confirm('هل أنت متأكد من حذف حسابك نهائياً وتحرير الاسم لكي يمكن تسجيله مجدداً؟')) {
        const uidToDelete = currentUserData.uid;
        const nameKeyToRelease = currentUserData.nameKey || normalizeUsernameKey(currentUserData.name);
        if (heartbeatInterval) {
            clearInterval(heartbeatInterval);
            heartbeatInterval = null;
        }
        try {
            await deleteDoc(doc(db, "users", uidToDelete));
            if (nameKeyToRelease) {
                await deleteDoc(doc(db, "usernames", nameKeyToRelease));
            }
        } catch (err) {}
        clearLocalSessionAndShowAuth();
        location.reload();
    }
};

document.getElementById('dropdown-logout').onclick = async () => {
    dropdownMenu.classList.remove('show');
    await setOffline();
    try {
        localStorage.removeItem('mody_chat_uid');
        localStorage.removeItem('mody_chat_profile');
    } catch (e) {}
    location.reload();
};
const groupModal = document.getElementById('group-modal');
document.getElementById('open-group-modal').onclick = () => {
    dropdownMenu.classList.remove('show');
    groupModal.classList.remove('hidden');
    renderMembersSelectList();
};
document.getElementById('close-group-modal').onclick = () => groupModal.classList.add('hidden');

function renderMembersSelectList() {
    const listContainer = document.getElementById('members-select-list');
    listContainer.innerHTML = '';
    if (!allUsers.length) {
        listContainer.innerHTML = '<p style="font-size:12.5px; color:#755c4c; text-align:center; padding:10px;">لا يوجد مستخدمون آخرون متاحون حالياً.</p>';
        return;
    }
    allUsers.forEach(u => {
        const label = document.createElement('label');
        label.className = 'member-checkbox';
        label.innerHTML = `
            <input type="checkbox" value="${escapeHTML(u.uid)}" data-name="${escapeHTML(u.name)}">
            <img class="avatar" src="${escapeHTML(u.photoURL)}" style="width:26px;height:26px;" alt="">
            <span>${escapeHTML(u.name)}</span>
        `;
        listContainer.appendChild(label);
    });
}

document.getElementById('create-group-confirm').onclick = async () => {
    const groupNameInput = document.getElementById('group-name-input');
    const groupDescInput = document.getElementById('group-desc-input');
    const groupName = groupNameInput?.value.trim() || '';
    const groupDesc = groupDescInput?.value.trim() || 'مجموعة دردشة مباشرة';
    if (!groupName) return alert('يرجى كتابة اسم المجموعة.');

    const checkboxes = document.querySelectorAll('#members-select-list input:checked');
    const members = [currentUserData.uid];
    checkboxes.forEach(cb => members.push(cb.value));

    if (members.length < 2) return alert('اختر عضواً واحداً على الأقل لإنشاء المجموعة.');

    try {
        const groupId = 'group_' + Date.now();
        const groupData = {
            id: groupId,
            name: groupName,
            description: groupDesc,
            sendMode: 'all',
            admin: currentUserData.uid,
            admins: [currentUserData.uid],
            members,
            photoURL: "https://cdn-icons-png.flaticon.com/512/1665/1665680.png",
            isGroup: true,
            lastMessageTime: Date.now()
        };
        await setDoc(doc(db, "groups", groupId), groupData);
        groupNameInput.value = "";
        if (groupDescInput) groupDescInput.value = "";
        groupModal.classList.add('hidden');
        alert('تم إنشاء المجموعة بنجاح 🎉');
    } catch (err) {
        alert('تعذر إنشاء المجموعة: ' + err.message);
    }
};

const groupSettingsModal = document.getElementById('group-settings-modal');
const groupSettingsBtn = document.getElementById('group-settings-btn');
const groupSendModeSelect = document.getElementById('group-send-mode-select');

function isUserGroupAdmin(groupObj, uid) {
    if (!groupObj || !uid) return false;
    const adminsList = Array.isArray(groupObj.admins) ? groupObj.admins : [];
    return groupObj.admin === uid || adminsList.includes(uid);
}

function syncChatSendPermissionUI() {
    const msgInputEl = document.getElementById('msg-input');
    const sendBtnEl = document.getElementById('send-btn');
    const stickerBtnEl = document.getElementById('sticker-btn');
    const attachBtnEl = document.getElementById('attach-btn');
    const micBtnEl = document.getElementById('mic-btn');
    const allowed = canSendInSelectedChat();

    if (!msgInputEl || !sendBtnEl) return;
    msgInputEl.disabled = !allowed;
    sendBtnEl.disabled = !allowed;
    if (stickerBtnEl) stickerBtnEl.disabled = !allowed;
    if (attachBtnEl) attachBtnEl.disabled = !allowed;
    if (micBtnEl) micBtnEl.disabled = !allowed;

    if (!allowed) {
        msgInputEl.placeholder = 'الإرسال متاح للمشرفين فقط في هذه المجموعة';
        document.getElementById('sticker-picker-bar')?.classList.add('hidden');
    } else {
        msgInputEl.placeholder = 'اكتب رسالتك هنا... 💬';
    }
}

groupSettingsBtn.onclick = () => {
    if (!selectedChatTarget?.isGroup) return;
    const latestGroup = allGroups.find(g => g.id === selectedChatTarget.id) || selectedChatTarget;
    selectedChatTarget = { ...latestGroup, isGroup: true };

    document.getElementById('edit-group-name-input').value = selectedChatTarget.name || '';
    document.getElementById('edit-group-desc-input').value = selectedChatTarget.description || '';
    groupSendModeSelect.value = selectedChatTarget.sendMode || 'all';
    renderGroupSettingsLists();
    groupSettingsModal.classList.remove('hidden');
};

document.getElementById('close-group-settings-btn').onclick = () => {
    groupSettingsModal.classList.add('hidden');
};

groupSendModeSelect.onchange = async () => {
    if (!selectedChatTarget?.isGroup) return;
    if (!isUserGroupAdmin(selectedChatTarget, currentUserData.uid)) {
        groupSendModeSelect.value = selectedChatTarget.sendMode || 'all';
        return alert('هذا الخيار متاح للمشرفين فقط.');
    }
    const mode = groupSendModeSelect.value;
    await updateDoc(doc(db, "groups", selectedChatTarget.id), { sendMode: mode });
    selectedChatTarget.sendMode = mode;
    syncChatSendPermissionUI();
};

function renderGroupSettingsLists() {
    const currentMembersEl = document.getElementById('current-group-members-list');
    const addMembersEl = document.getElementById('add-group-members-list');
    const members = Array.isArray(selectedChatTarget.members) ? selectedChatTarget.members : [];
    const iAmAdmin = isUserGroupAdmin(selectedChatTarget, currentUserData.uid);

    currentMembersEl.innerHTML = '';
    members.forEach(uid => {
        const row = document.createElement('div');
        row.className = 'member-row';
        const memberIsAdmin = isUserGroupAdmin(selectedChatTarget, uid);
        const canManage = iAmAdmin && uid !== currentUserData.uid && uid !== selectedChatTarget.admin;

        row.innerHTML = `
            <span>${escapeHTML(getUserNameById(uid))}</span>
            <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                ${memberIsAdmin ? '<span class="role-tag">مشرف</span>' : '<span class="role-tag" style="background:#f5e9dc; color:#654b3b;">عضو</span>'}
                ${canManage ? `<button type="button" class="btn-success-sm small-action-btn role-btn" data-uid="${escapeHTML(uid)}">${memberIsAdmin ? 'سحب الإشراف' : 'ترقية لمشرف'}</button>` : ''}
                ${canManage ? `<button type="button" class="btn-danger small-action-btn kick-btn" data-uid="${escapeHTML(uid)}">إزالة</button>` : ''}
            </div>
        `;
        currentMembersEl.appendChild(row);
    });

    currentMembersEl.querySelectorAll('.role-btn').forEach(btn => {
        btn.onclick = async () => {
            const targetUid = btn.dataset.uid;
            const currentAdmins = Array.from(new Set([...(selectedChatTarget.admins || []), selectedChatTarget.admin].filter(Boolean)));
            const nextAdmins = currentAdmins.includes(targetUid)
                ? currentAdmins.filter(id => id !== targetUid)
                : [...currentAdmins, targetUid];
            await updateDoc(doc(db, "groups", selectedChatTarget.id), { admins: nextAdmins });
            selectedChatTarget.admins = nextAdmins;
            renderGroupSettingsLists();
            syncChatSendPermissionUI();
        };
    });

    currentMembersEl.querySelectorAll('.kick-btn').forEach(btn => {
        btn.onclick = async () => {
            const targetUid = btn.dataset.uid;
            if (!confirm('إزالة هذا العضو من المجموعة؟')) return;
            const updatedMembers = selectedChatTarget.members.filter(id => id !== targetUid);
            const updatedAdmins = (selectedChatTarget.admins || []).filter(id => id !== targetUid);
            await updateDoc(doc(db, "groups", selectedChatTarget.id), {
                members: updatedMembers,
                admins: updatedAdmins
            });
            selectedChatTarget.members = updatedMembers;
            selectedChatTarget.admins = updatedAdmins;
            renderGroupSettingsLists();
            document.getElementById('chat-user-status').textContent = `مجموعة • ${updatedMembers.length} أعضاء`;
        };
    });

    const availableToAdd = allUsers.filter(u => !members.includes(u.uid));
    addMembersEl.innerHTML = '';
    if (!availableToAdd.length) {
        addMembersEl.innerHTML = '<p style="font-size:12px; color:#755c4c; text-align:center; padding:8px;">جميع المستخدمين مضافون بالفعل.</p>';
    } else {
        availableToAdd.forEach(u => {
            const label = document.createElement('label');
            label.className = 'member-checkbox';
            label.innerHTML = `
                <input type="checkbox" value="${escapeHTML(u.uid)}">
                <img class="avatar" src="${escapeHTML(u.photoURL)}" style="width:24px;height:24px;" alt="">
                <span>${escapeHTML(u.name)}</span>
            `;
            addMembersEl.appendChild(label);
        });
    }
}

document.getElementById('save-group-name-btn').onclick = async () => {
    if (!selectedChatTarget?.isGroup) return;
    const newName = document.getElementById('edit-group-name-input').value.trim();
    if (!newName) return alert('يرجى إدخال اسم صحيح للمجموعة.');
    await updateDoc(doc(db, "groups", selectedChatTarget.id), { name: newName });
    selectedChatTarget.name = newName;
    document.getElementById('chat-user-name').textContent = newName;
    alert('تم تحديث اسم المجموعة.');
};

document.getElementById('save-group-desc-btn').onclick = async () => {
    if (!selectedChatTarget?.isGroup) return;
    const newDesc = document.getElementById('edit-group-desc-input').value.trim();
    await updateDoc(doc(db, "groups", selectedChatTarget.id), { description: newDesc });
    selectedChatTarget.description = newDesc;
    alert('تم تحديث وصف المجموعة.');
};

document.getElementById('add-selected-members-btn').onclick = async () => {
    if (!selectedChatTarget?.isGroup) return;
    const checked = Array.from(document.querySelectorAll('#add-group-members-list input:checked')).map(cb => cb.value);
    if (!checked.length) return alert('اختر عضواً واحداً على الأقل للإضافة.');

    const updatedMembers = Array.from(new Set([...(selectedChatTarget.members || []), ...checked]));
    await updateDoc(doc(db, "groups", selectedChatTarget.id), { members: updatedMembers });
    selectedChatTarget.members = updatedMembers;
    document.getElementById('chat-user-status').textContent = `مجموعة • ${updatedMembers.length} أعضاء`;
    renderGroupSettingsLists();
    alert('تمت إضافة الأعضاء بنجاح.');
};

document.getElementById('leave-group-btn').onclick = async () => {
    if (!selectedChatTarget?.isGroup) return;
    if (!confirm('هل تريد مغادرة هذه المجموعة؟')) return;

    const remaining = (selectedChatTarget.members || []).filter(id => id !== currentUserData.uid);
    if (remaining.length === 0) {
        await deleteDoc(doc(db, "groups", selectedChatTarget.id));
    } else {
        const updates = {
            members: remaining,
            admins: (selectedChatTarget.admins || []).filter(id => id !== currentUserData.uid)
        };
        if (selectedChatTarget.admin === currentUserData.uid) {
            updates.admin = remaining[0];
            if (!updates.admins.includes(remaining[0])) updates.admins.push(remaining[0]);
        }
        await updateDoc(doc(db, "groups", selectedChatTarget.id), updates);
    }

    groupSettingsModal.classList.add('hidden');
    document.getElementById('back-btn').click();
    alert('تمت مغادرة المجموعة.');
};
function getTypingTextForChat(chatId, isGroup, targetUid) {
    const meta = chatMetadata[chatId] || {};
    const now = Date.now();
    if (isGroup) {
        const typers = [];
        (selectedChatTarget?.members || []).forEach(memberId => {
            if (memberId !== currentUserData?.uid && meta[`typing_${memberId}`] && (now - (meta[`typingAt_${memberId}`] || 0) < 4000)) {
                typers.push(meta[`typing_${memberId}`]);
            }
        });
        return typers.length ? `${typers.join('، ')} يكتب الآن... ✍️` : '';
    }
    if (targetUid && meta[`typing_${targetUid}`] && (now - (meta[`typingAt_${targetUid}`] || 0) < 4000)) {
        return 'يكتب الآن... ✍️';
    }
    return '';
}

function refreshActiveHeaderStatus() {
    if (!selectedChatTarget) return;
    const statusEl = document.getElementById('chat-user-status');
    const chatId = selectedChatTarget.isGroup
        ? selectedChatTarget.id
        : [currentUserData.uid, selectedChatTarget.uid].sort().join('_');
    const typingStr = getTypingTextForChat(chatId, selectedChatTarget.isGroup, selectedChatTarget.uid);

    if (typingStr) {
        statusEl.textContent = typingStr;
        statusEl.classList.add('typing-indicator-text');
    } else {
        statusEl.classList.remove('typing-indicator-text');
        if (selectedChatTarget.isGroup) {
            const descPart = selectedChatTarget.description ? ` • ${selectedChatTarget.description}` : '';
            statusEl.textContent = `مجموعة • ${(selectedChatTarget.members || []).length} أعضاء${descPart}`;
        } else {
            const liveUser = allUsers.find(u => u.uid === selectedChatTarget.uid) || selectedChatTarget;
            statusEl.textContent = liveUser.online ? '🟢 متصل الآن' : '⚫ غير متصل';
        }
    }
}

function loadUsersAndGroups() {
    try {
        onSnapshot(collection(db, "chats"), (snapshot) => {
            chatMetadata = {};
            snapshot.forEach(docSnap => {
                chatMetadata[docSnap.id] = docSnap.data();
            });
            updateSidebarList();
            refreshActiveHeaderStatus();
        }, () => {});

        onSnapshot(collection(db, "users"), (snapshot) => {
            allUsers = [];
            const now = Date.now();
            snapshot.forEach(docSnap => {
                const u = docSnap.data();
                if (u && docSnap.id !== currentUserData.uid && u.name) {
                    const isReallyOnline = Boolean(u.online && u.lastSeen && (now - u.lastSeen < 10000));
                    allUsers.push({ ...u, online: isReallyOnline });
                }
            });
            updateSidebarList();
            refreshActiveHeaderStatus();
        }, () => {});

        onSnapshot(collection(db, "groups"), (snapshot) => {
            allGroups = [];
            snapshot.forEach(docSnap => {
                const g = docSnap.data();
                if (g && Array.isArray(g.members) && g.members.includes(currentUserData.uid)) {
                    allGroups.push(g);
                }
            });
            if (selectedChatTarget?.isGroup) {
                const stillInGroup = allGroups.find(g => g.id === selectedChatTarget.id);
                if (stillInGroup) {
                    selectedChatTarget = { ...stillInGroup, isGroup: true };
                    document.getElementById('chat-user-name').textContent = stillInGroup.name;
                    refreshActiveHeaderStatus();
                    syncChatSendPermissionUI();
                }
            }
            updateSidebarList();
        }, () => {});
    } catch (e) {}
}

function updateSidebarList() {
    const list = document.getElementById('users-list');
    if (!list || !currentUserData) return;
    const searchInput = document.getElementById('search-user');
    const searchTerm = searchInput?.value.toLowerCase() || '';
    list.innerHTML = '';

    const combinedItems = [];

    allGroups.forEach(g => {
        if (g?.name && !g.name.toLowerCase().includes(searchTerm)) return;
        const meta = chatMetadata[g.id] || {};
        const unread = meta[`unread_${currentUserData.uid}`] || 0;
        const lastTime = meta.lastMessageTime || g.lastMessageTime || 0;
        const typingText = getTypingTextForChat(g.id, true, null);
        combinedItems.push({
            ...g,
            isGroup: true,
            unread,
            lastTime,
            isTyping: Boolean(typingText),
            lastText: typingText || meta.lastMessageText || `مجموعة (${g.members.length} أعضاء)`
        });
    });

    allUsers.forEach(u => {
        if (u?.name && !u.name.toLowerCase().includes(searchTerm)) return;
        const chatId = [currentUserData.uid, u.uid].sort().join('_');
        const meta = chatMetadata[chatId] || {};
        const unread = meta[`unread_${currentUserData.uid}`] || 0;
        const lastTime = meta.lastMessageTime || 0;
        const typingText = getTypingTextForChat(chatId, false, u.uid);
        const statusText = typingText || meta.lastMessageText || (u.online ? '🟢 متصل الآن' : '⚫ غير متصل');

        combinedItems.push({
            ...u,
            isGroup: false,
            unread,
            lastTime,
            isTyping: Boolean(typingText),
            lastText: statusText
        });
    });

    if (!combinedItems.length) {
        list.innerHTML = '<p style="font-size:13px; color:#755c4c; text-align:center; padding:24px 12px;">لا توجد محادثات أو مستخدمون آخرون متصلون بعد. يمكنك إنشاء مجموعة جديدة أو فتح نافذة ثانية باسم مستخدم آخر.</p>';
        return;
    }

    combinedItems.sort((a, b) => {
        const aOnline = a.online ? 1 : 0;
        const bOnline = b.online ? 1 : 0;
        if (aOnline !== bOnline) return bOnline - aOnline;
        return (b.lastTime || 0) - (a.lastTime || 0);
    });

    combinedItems.forEach(item => {
        const isSelected = item.isGroup
            ? selectedChatTarget?.id === item.id
            : selectedChatTarget?.uid === item.uid;

        const div = document.createElement('div');
        div.className = `user-item ${isSelected ? 'active' : ''}`;
        const badgeHTML = item.unread > 0 ? `<div class="unread-badge">${item.unread}</div>` : '';

        div.innerHTML = `
            <div class="user-item-left">
                <div class="avatar-container">
                    <img class="avatar" src="${escapeHTML(item.photoURL || '')}" alt="">
                    ${!item.isGroup ? `<div class="status-dot ${item.online ? 'online' : ''}"></div>` : ''}
                </div>
                <div class="user-item-info">
                    <h4>${item.isGroup ? '👥 ' : ''}${escapeHTML(item.name || '')}</h4>
                    <p class="${item.isTyping ? 'typing-indicator-text' : ''}" style="${item.unread > 0 && !item.isTyping ? 'color:#2c1e16; font-weight:700;' : ''}">${escapeHTML(item.lastText || '')}</p>
                </div>
            </div>
            ${badgeHTML}
        `;
        div.onclick = () => openChatTarget(item, item.isGroup);
        list.appendChild(div);
    });
}

document.getElementById('search-user').oninput = () => updateSidebarList();
const longpressSheet = document.getElementById('longpress-sheet');
const longpressEmojisEl = document.getElementById('longpress-emojis');
const longpressActionsEl = document.getElementById('longpress-actions');

function closeLongpressMenu() {
    longpressSheet.classList.add('hidden');
    longpressEmojisEl.innerHTML = '';
    longpressActionsEl.innerHTML = '';
}

longpressSheet.onclick = closeLongpressMenu;

function openMessageLongpressMenu(chatId, msgId, m, msgRef, isMe) {
    if (m.deleted) return;
    longpressEmojisEl.innerHTML = '';
    longpressActionsEl.innerHTML = '';

    QUICK_EMOJIS.forEach(emoji => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'longpress-emoji-btn';
        btn.textContent = emoji;
        btn.onclick = async () => {
            closeLongpressMenu();
            await toggleMessageReaction(chatId, msgId, m.reactions, emoji);
        };
        longpressEmojisEl.appendChild(btn);
    });

    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'btn-secondary';
    replyBtn.textContent = '↩ رد';
    replyBtn.onclick = () => {
        closeLongpressMenu();
        setReplyingTo(msgId, m);
    };
    longpressActionsEl.appendChild(replyBtn);

    if (isMe && m.type === 'text') {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn-secondary';
        editBtn.textContent = '✏️ تعديل';
        editBtn.onclick = async () => {
            closeLongpressMenu();
            await editExistingMessage(m, msgRef);
        };
        longpressActionsEl.appendChild(editBtn);
    }

    if (isMe) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger';
        delBtn.textContent = '🗑️ حذف';
        delBtn.onclick = async () => {
            closeLongpressMenu();
            await deleteExistingMessage(m, msgRef);
        };
        longpressActionsEl.appendChild(delBtn);
    }

    longpressSheet.classList.remove('hidden');
}

function isWithin24Hours(msgData) {
    if (!msgData.createdAt) return true;
    const msgTime = msgData.createdAt.toMillis
        ? msgData.createdAt.toMillis()
        : (msgData.createdAt.seconds ? msgData.createdAt.seconds * 1000 : msgData.createdAt);
    return ((Date.now() - msgTime) / (1000 * 60 * 60)) <= 24;
}

async function editExistingMessage(msgData, msgRef) {
    if (!isWithin24Hours(msgData)) {
        return alert('لا يمكن تعديل الرسالة بعد مرور 24 ساعة.');
    }
    const newText = prompt("اكتب النص الجديد:", msgData.text || "");
    if (newText && newText.trim() !== "") {
        await updateDoc(msgRef, { text: newText.trim(), edited: true });
    }
}

async function deleteExistingMessage(msgData, msgRef) {
    if (!isWithin24Hours(msgData)) {
        return alert('لا يمكن حذف الرسالة بعد مرور 24 ساعة.');
    }
    if (confirm("هل تريد حذف هذه الرسالة لدى الجميع؟")) {
        await updateDoc(msgRef, { deleted: true, text: "", sticker: "", fileData: null });
    }
}

function renderStickerPicker() {
    const picker = document.getElementById('sticker-picker-bar');
    if (!picker) return;
    picker.innerHTML = '';
    STICKERS.forEach(st => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sticker-item-btn';
        btn.textContent = st;
        btn.onclick = async () => {
            picker.classList.add('hidden');
            await sendMessage({ type: 'sticker', sticker: st, text: `استيكر ${st}` });
        };
        picker.appendChild(btn);
    });
}

document.getElementById('sticker-btn').onclick = (e) => {
    e.stopPropagation();
    if (!canSendInSelectedChat()) {
        return alert('إرسال الاستيكرات متاح للمشرفين فقط في هذه المجموعة.');
    }
    document.getElementById('sticker-picker-bar')?.classList.toggle('hidden');
};

function setReplyingTo(msgId, msgData) {
    replyingToMessage = {
        id: msgId,
        senderName: msgData.senderName || 'مستخدم',
        text: msgData.type === 'sticker' ? (msgData.sticker || 'استيكر') :
            (msgData.text || (
                msgData.type === 'image' ? 'صورة' :
                msgData.type === 'audio' ? 'رسالة صوتية' : 'ملف'
            ))
    };
    document.getElementById('reply-target-sender').textContent = replyingToMessage.senderName;
    document.getElementById('reply-target-text').textContent = replyingToMessage.text;
    document.getElementById('reply-preview-bar').classList.remove('hidden');
    document.getElementById('msg-input').focus();
}

function clearReplyingTo() {
    replyingToMessage = null;
    document.getElementById('reply-preview-bar').classList.add('hidden');
    document.getElementById('reply-target-sender').textContent = '';
    document.getElementById('reply-target-text').textContent = '';
}

document.getElementById('cancel-reply-btn').onclick = clearReplyingTo;

async function toggleMessageReaction(chatId, msgId, currentReactions, emoji) {
    if (!currentUserData?.uid) return;
    const reactions = { ...(currentReactions || {}) };
    const usersList = Array.isArray(reactions[emoji]) ? [...reactions[emoji]] : [];
    const myIndex = usersList.indexOf(currentUserData.uid);

    if (myIndex > -1) {
        usersList.splice(myIndex, 1);
    } else {
        usersList.push(currentUserData.uid);
    }

    if (usersList.length > 0) {
        reactions[emoji] = usersList;
    } else {
        delete reactions[emoji];
    }

    try {
        await updateDoc(doc(db, "chats", chatId, "messages", msgId), { reactions });
    } catch (err) {}
}

async function updateTypingState(typing) {
    if (!currentUserData?.uid || !selectedChatTarget) return;
    const chatId = selectedChatTarget.isGroup
        ? selectedChatTarget.id
        : [currentUserData.uid, selectedChatTarget.uid].sort().join('_');
    try {
        await setDoc(doc(db, "chats", chatId), {
            [`typing_${currentUserData.uid}`]: typing ? currentUserData.name : false,
            [`typingAt_${currentUserData.uid}`]: typing ? Date.now() : 0
        }, { merge: true });
    } catch (e) {}
}

document.getElementById('msg-input').addEventListener('input', () => {
    if (!selectedChatTarget) return;
    if (!isCurrentlyTyping) {
        isCurrentlyTyping = true;
        updateTypingState(true);
    }
    if (typingTimeout) clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
        isCurrentlyTyping = false;
        updateTypingState(false);
    }, 1800);
});

async function openChatTarget(target, isGroup) {
    if (mediaRecorder && mediaRecorder.state === 'recording') {
        cancelVoiceRecording();
    }
    clearReplyingTo();
    document.getElementById('sticker-picker-bar')?.classList.add('hidden');

    selectedChatTarget = { ...target, isGroup };
    document.getElementById('main-screen')?.classList.add('in-chat');
    document.getElementById('no-chat-selected')?.classList.add('hidden');
    document.getElementById('active-chat')?.classList.remove('hidden');

    document.getElementById('chat-user-name').textContent = target.name || '';
    document.getElementById('chat-user-avatar').src = target.photoURL || selectedAvatarUrl;

    const voiceCallBtn = document.getElementById('voice-call-btn');
    const videoCallBtn = document.getElementById('video-call-btn');

    if (isGroup) {
        groupSettingsBtn?.classList.remove('hidden');
        voiceCallBtn?.classList.add('hidden');
        videoCallBtn?.classList.add('hidden');
        document.getElementById('chat-user-dot').className = 'status-dot online';
    } else {
        groupSettingsBtn?.classList.add('hidden');
        voiceCallBtn?.classList.remove('hidden');
        videoCallBtn?.classList.remove('hidden');
        document.getElementById('chat-user-dot').className = `status-dot ${target.online ? 'online' : ''}`;
    }

    refreshActiveHeaderStatus();
    syncChatSendPermissionUI();

    const chatId = isGroup ? target.id : [currentUserData.uid, target.uid].sort().join('_');
    try {
        await setDoc(doc(db, "chats", chatId), { [`unread_${currentUserData.uid}`]: 0 }, { merge: true });
    } catch (e) {}

    if (unsubscribeMessages) unsubscribeMessages();
    if (unsubscribeTyping) unsubscribeTyping();

    unsubscribeTyping = onSnapshot(doc(db, "chats", chatId), () => {
        refreshActiveHeaderStatus();
    }, () => {});

    const q = query(collection(db, "chats", chatId, "messages"), orderBy("createdAt", "asc"));
    unsubscribeMessages = onSnapshot(q, async (snap) => {
        const box = document.getElementById('messages-box');
        if (!box) return;
        box.innerHTML = '';
        const unreadUpdates = [];

        snap.forEach(docSnap => {
            const m = docSnap.data();
            const div = document.createElement('div');
            div.dataset.msgId = docSnap.id;
            const isMe = m.senderId === currentUserData.uid;
            const isStickerMsg = !m.deleted && m.type === 'sticker' && m.sticker;
            div.className = `msg ${isMe ? 'me' : 'other'} ${isStickerMsg ? 'sticker-msg' : ''}`;

            if (!isMe && !m.read) {
                unreadUpdates.push(updateDoc(docSnap.ref, { read: true }));
            }

            const quoteHTML = (m.replyTo && !m.deleted)
                ? `<div class="quoted-msg" data-reply-id="${escapeHTML(m.replyTo.id || '')}">
                       <strong>${escapeHTML(m.replyTo.senderName || 'مستخدم')}</strong>
                       <span>${escapeHTML(m.replyTo.text || '')}</span>
                   </div>`
                : '';

            let contentHTML = '';
            if (m.deleted) {
                contentHTML = `<span class="msg-deleted">تم حذف هذه الرسالة</span>`;
            } else if (m.type === 'sticker' && m.sticker) {
                contentHTML = `<div class="sticker-bubble">${escapeHTML(m.sticker)}</div>`;
            } else if (m.type === 'image' && m.fileData) {
                contentHTML = `<img src="${m.fileData}" alt="صورة">`;
            } else if (m.type === 'audio' && m.fileData) {
                contentHTML = `<audio controls src="${m.fileData}"></audio>`;
            } else if (m.type === 'file' && m.fileData) {
                contentHTML = `<a class="doc-link" href="${m.fileData}" download="${escapeHTML(m.fileName || 'ملف')}">تحميل: ${escapeHTML(m.fileName || 'مستند')}</a>`;
            } else {
                contentHTML = `<span>${escapeHTML(m.text || '')}</span> ${m.edited ? '<small style="color:#8c7262; font-size:10px;">(معدلة)</small>' : ''}`;
            }

            const reactionsObj = m.reactions || {};
            const chips = QUICK_EMOJIS.filter(em => Array.isArray(reactionsObj[em]) && reactionsObj[em].length > 0);
            const reactionsHTML = (!m.deleted && chips.length > 0)
                ? `<div class="reactions-badge-row">
                       ${chips.map(em => {
                           const count = reactionsObj[em].length;
                           const active = reactionsObj[em].includes(currentUserData.uid);
                           return `<button type="button" class="reaction-chip ${active ? 'active' : ''}" data-emoji="${em}">${em} ${count}</button>`;
                       }).join('')}
                   </div>`
                : '';

            let ticksHTML = '';
            if (isMe && !m.deleted && !isGroup) {
                if (m.read) {
                    ticksHTML = `<span class="ticks read" title="تمت القراءة">✓✓</span>`;
                } else if (target.online) {
                    ticksHTML = `<span class="ticks sent-two" title="تم التسليم">✓✓</span>`;
                } else {
                    ticksHTML = `<span class="ticks sent-one" title="تم الإرسال">✓</span>`;
                }
            }

            const msgDate = m.createdAt?.toDate ? m.createdAt.toDate() : new Date();
            const timeStr = msgDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

            div.innerHTML = `
                ${!isMe && isGroup ? `<strong style="display:block; color:#b04923; font-size:12px; margin-bottom:3px;">${escapeHTML(m.senderName || 'عضو')}</strong>` : ''}
                ${quoteHTML}
                ${contentHTML}
                ${reactionsHTML}
                <div class="msg-time">
                    <span>${timeStr}</span>
                    ${ticksHTML}
                </div>
            `;

            const quotedEl = div.querySelector('.quoted-msg');
            if (quotedEl && quotedEl.dataset.replyId) {
                quotedEl.onclick = (e) => {
                    e.stopPropagation();
                    const targetMsg = box.querySelector(`[data-msg-id="${quotedEl.dataset.replyId}"]`);
                    if (targetMsg) targetMsg.scrollIntoView({ behavior: 'smooth', block: 'center' });
                };
            }

            div.querySelectorAll('.reaction-chip').forEach(chip => {
                chip.onclick = async (e) => {
                    e.stopPropagation();
                    await toggleMessageReaction(chatId, docSnap.id, m.reactions, chip.dataset.emoji);
                };
            });

            if (!m.deleted) {
                let pressTimer = null;
                let longpressTriggered = false;

                div.oncontextmenu = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openMessageLongpressMenu(chatId, docSnap.id, m, docSnap.ref, isMe);
                };

                div.ontouchstart = () => {
                    longpressTriggered = false;
                    pressTimer = setTimeout(() => {
                        longpressTriggered = true;
                        openMessageLongpressMenu(chatId, docSnap.id, m, docSnap.ref, isMe);
                    }, 550);
                };

                div.ontouchmove = () => {
                    if (pressTimer) clearTimeout(pressTimer);
                };

                div.ontouchend = (e) => {
                    if (pressTimer) clearTimeout(pressTimer);
                    if (longpressTriggered) {
                        e.preventDefault();
                    }
                };
            }

            box.appendChild(div);
        });

        if (unreadUpdates.length > 0) {
            try {
                await Promise.all(unreadUpdates);
                await setDoc(doc(db, "chats", chatId), { [`unread_${currentUserData.uid}`]: 0 }, { merge: true });
            } catch (e) {}
        }

        box.scrollTop = box.scrollHeight;
    }, () => {});
}
document.getElementById('back-btn').onclick = () => {
    if (mediaRecorder && mediaRecorder.state === 'recording') {
        cancelVoiceRecording();
    }
    isCurrentlyTyping = false;
    updateTypingState(false);
    clearReplyingTo();
    document.getElementById('sticker-picker-bar')?.classList.add('hidden');
    selectedChatTarget = null;
    groupSettingsBtn.classList.add('hidden');
    document.getElementById('main-screen').classList.remove('in-chat');
    updateSidebarList();
};

document.getElementById('clear-chat-btn').onclick = async () => {
    if (!selectedChatTarget) return;
    if (confirm('هل أنت متأكد من مسح جميع رسائل هذه المحادثة؟')) {
        const chatId = selectedChatTarget.isGroup
            ? selectedChatTarget.id
            : [currentUserData.uid, selectedChatTarget.uid].sort().join('_');
        const msgRef = collection(db, "chats", chatId, "messages");
        const snapshot = await getDocs(msgRef);
        await Promise.all(snapshot.docs.map(d => deleteDoc(d.ref)));
        await setDoc(doc(db, "chats", chatId), { lastMessageText: "", lastMessageTime: 0 }, { merge: true });
        alert('تم مسح المحادثة.');
    }
};

function canSendInSelectedChat() {
    if (!selectedChatTarget) return false;
    if (!selectedChatTarget.isGroup) return true;
    const latestGroup = allGroups.find(g => g.id === selectedChatTarget.id) || selectedChatTarget;
    if ((latestGroup.sendMode || 'all') === 'admins') {
        return isUserGroupAdmin(latestGroup, currentUserData.uid);
    }
    return true;
}

async function sendMessage(payload) {
    if (isSendingMessage) return;
    if (!selectedChatTarget) {
        alert('اختر محادثة أولاً.');
        return;
    }
    if (!canSendInSelectedChat()) {
        alert('إرسال الرسائل في هذه المجموعة متاح للمشرفين فقط.');
        return;
    }

    isSendingMessage = true;
    try {
        const chatId = selectedChatTarget.isGroup
            ? selectedChatTarget.id
            : [currentUserData.uid, selectedChatTarget.uid].sort().join('_');

        await addDoc(collection(db, "chats", chatId, "messages"), {
            senderId: currentUserData.uid,
            senderName: currentUserData.name,
            createdAt: serverTimestamp(),
            read: false,
            deleted: false,
            edited: false,
            replyTo: replyingToMessage ? { ...replyingToMessage } : null,
            reactions: {},
            ...payload
        });

        clearReplyingTo();
        isCurrentlyTyping = false;
        if (typingTimeout) clearTimeout(typingTimeout);

        const previewText = payload.type === 'sticker'
            ? `استيكر ${payload.sticker || ''}`.trim()
            : (payload.text || (
                payload.type === 'image' ? 'صورة' :
                payload.type === 'audio' ? 'رسالة صوتية' : 'ملف'
            ));

        const metaUpdate = {
            lastMessageTime: Date.now(),
            lastMessageText: previewText,
            [`typing_${currentUserData.uid}`]: false,
            [`typingAt_${currentUserData.uid}`]: 0
        };

        if (selectedChatTarget.isGroup) {
            (selectedChatTarget.members || []).forEach(memberId => {
                if (memberId !== currentUserData.uid) {
                    metaUpdate[`unread_${memberId}`] = increment(1);
                    triggerNotification(selectedChatTarget.name, previewText);
                }
            });
        } else {
            metaUpdate[`unread_${selectedChatTarget.uid}`] = increment(1);
            triggerNotification(currentUserData.name, previewText);
        }

        await setDoc(doc(db, "chats", chatId), metaUpdate, { merge: true });

        if (!selectedChatTarget.isGroup) {
            await triggerOfflineAssistantReply(chatId, selectedChatTarget, previewText);
        }
    } catch (err) {
        alert('فشل إرسال الرسالة: ' + err.message);
    } finally {
        isSendingMessage = false;
    }
}

function triggerNotification(senderName, text) {
    if (window.Notification && Notification.permission === "granted") {
        try {
            new Notification(`رسالة جديدة من ${senderName}`, { body: text });
        } catch (e) {}
    }
}

const msgInputEl = document.getElementById('msg-input');
const sendBtnEl = document.getElementById('send-btn');

async function handleTextSend() {
    const text = msgInputEl.value.trim();
    if (!text) {
        msgInputEl.focus();
        return;
    }
    msgInputEl.value = '';
    document.getElementById('sticker-picker-bar')?.classList.add('hidden');
    await sendMessage({ type: 'text', text });
    msgInputEl.focus();
}

sendBtnEl.onclick = handleTextSend;
msgInputEl.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleTextSend();
    }
};

function compressImage(file) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = (event) => {
            const img = new Image();
            img.src = event.target.result;
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const maxWidth = 800;
                const scale = maxWidth / img.width;
                canvas.width = img.width > maxWidth ? maxWidth : img.width;
                canvas.height = img.width > maxWidth ? img.height * scale : img.height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', 0.7));
            };
        };
    });
}

const fileInput = document.getElementById('file-input');
document.getElementById('attach-btn').onclick = () => {
    if (!canSendInSelectedChat()) {
        return alert('إرسال الملفات متاح للمشرفين فقط في هذه المجموعة.');
    }
    fileInput.click();
};

fileInput.onchange = async (e) => {
    const file = e.target.files[0];
    if (!file || !selectedChatTarget) return;

    try {
        if (file.type.startsWith('image/')) {
            const compressedBase64 = await compressImage(file);
            await sendMessage({ type: 'image', fileData: compressedBase64, fileName: file.name });
        } else if (file.size > 750 * 1024) {
            alert('الحد الأقصى لحجم الملفات المرفقة هو 750 كيلوبايت.');
        } else {
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = async () => {
                await sendMessage({ type: 'file', fileData: reader.result, fileName: file.name });
            };
        }
    } catch (err) {
        alert('حدث خطأ أثناء رفع الملف: ' + err.message);
    } finally {
        fileInput.value = '';
    }
};

let mediaRecorder = null;
let audioChunks = [];
let activeAudioStream = null;
let shouldSendOnStop = false;
let recTimerInterval = null;
let recSeconds = 0;

const micBtn = document.getElementById('mic-btn');
const voiceRecorderBar = document.getElementById('voice-recorder-bar');
const recTimerText = document.getElementById('rec-timer-text');
const recSendBtn = document.getElementById('rec-send-btn');
const recCancelBtn = document.getElementById('rec-cancel-btn');

function formatTimer(sec) {
    const mins = String(Math.floor(sec / 60)).padStart(2, '0');
    const rem = String(sec % 60).padStart(2, '0');
    return `${mins}:${rem}`;
}

function stopVoiceTimer() {
    if (recTimerInterval) {
        clearInterval(recTimerInterval);
        recTimerInterval = null;
    }
    recSeconds = 0;
    recTimerText.textContent = '🎙️ جاري التسجيل... 00:00';
}

function cleanupVoiceStream() {
    if (activeAudioStream) {
        activeAudioStream.getTracks().forEach(t => t.stop());
        activeAudioStream = null;
    }
    voiceRecorderBar.classList.add('hidden');
    stopVoiceTimer();
}

function cancelVoiceRecording() {
    shouldSendOnStop = false;
    if (mediaRecorder && mediaRecorder.state === 'recording') {
        mediaRecorder.stop();
    } else {
        cleanupVoiceStream();
    }
}

micBtn.onclick = async () => {
    if (!selectedChatTarget) {
        return alert('اختر محادثة أولاً لتسجيل رسالة صوتية.');
    }
    if (!canSendInSelectedChat()) {
        return alert('إرسال الرسائل الصوتية متاح للمشرفين فقط في هذه المجموعة.');
    }

    if (mediaRecorder && mediaRecorder.state === 'recording') {
        shouldSendOnStop = true;
        mediaRecorder.stop();
        return;
    }

    try {
        activeAudioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaRecorder = new MediaRecorder(activeAudioStream);
        audioChunks = [];
        shouldSendOnStop = false;

        mediaRecorder.ondataavailable = (e) => {
            if (e.data.size > 0) audioChunks.push(e.data);
        };

        mediaRecorder.onstop = async () => {
            const sendNow = shouldSendOnStop;
            const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
            cleanupVoiceStream();

            if (!sendNow || audioBlob.size === 0) return;

            if (audioBlob.size > 750 * 1024) {
                alert('الرسالة الصوتية كبيرة جداً، يرجى تسجيل مقطع أقصر.');
                return;
            }

            const reader = new FileReader();
            reader.readAsDataURL(audioBlob);
            reader.onloadend = async () => {
                await sendMessage({ type: 'audio', fileData: reader.result });
            };
        };

        mediaRecorder.start();
        voiceRecorderBar.classList.remove('hidden');
        recSeconds = 0;
        recTimerText.textContent = '🎙️ جاري التسجيل... 00:00';
        recTimerInterval = setInterval(() => {
            recSeconds += 1;
            recTimerText.textContent = `🎙️ جاري التسجيل... ${formatTimer(recSeconds)}`;
        }, 1000);
    } catch (err) {
        cleanupVoiceStream();
        alert('يرجى السماح بالوصول إلى الميكروفون.');
    }
};

recSendBtn.onclick = () => {
    if (mediaRecorder && mediaRecorder.state === 'recording') {
        shouldSendOnStop = true;
        mediaRecorder.stop();
    }
};

recCancelBtn.onclick = () => {
    cancelVoiceRecording();
};
const callOverlay = document.getElementById('call-overlay');
const callPeerNameEl = document.getElementById('call-peer-name');
const callStatusLabelEl = document.getElementById('call-status-label');
const callPeerAvatarEl = document.getElementById('call-peer-avatar');
const callAvatarBoxEl = document.getElementById('call-avatar-box');
const callTypeBadgeEl = document.getElementById('call-type-badge');
const localVideoEl = document.getElementById('local-video');
const remoteVideoEl = document.getElementById('remote-video');
const acceptCallBtn = document.getElementById('accept-call-btn');
const toggleMuteBtn = document.getElementById('toggle-mute-btn');
const toggleCamBtn = document.getElementById('toggle-cam-btn');
const hangupCallBtn = document.getElementById('hangup-call-btn');

function setupCallUI({ name, avatar, isVideo, statusText, showAccept }) {
    callPeerNameEl.textContent = name || 'مستخدم';
    callPeerAvatarEl.src = avatar || selectedAvatarUrl;
    callStatusLabelEl.textContent = statusText || 'جاري الاتصال...';
    callTypeBadgeEl.textContent = isVideo ? 'مكالمة فيديو' : 'مكالمة صوتية';
    callAvatarBoxEl.classList.toggle('hidden', Boolean(isVideo));
    remoteVideoEl.classList.toggle('hidden', !isVideo);
    localVideoEl.classList.toggle('hidden', !isVideo);
    toggleCamBtn.classList.toggle('hidden', !isVideo);
    acceptCallBtn.classList.toggle('hidden', !showAccept);
    callOverlay.classList.remove('hidden');
}

async function initLocalMedia(isVideo) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("المتصفح أو التطبيق لا يدعم الوصول للوسائط.");
    }
    if (localStream) {
        localStream.getTracks().forEach(t => t.stop());
        localStream = null;
    }
    localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
        },
        video: isVideo ? {
            facingMode: "user",
            width: { ideal: 640 },
            height: { ideal: 480 }
        } : false
    });
    if (isVideo) {
        localVideoEl.srcObject = localStream;
    }
    isMicMuted = false;
    isCamOff = false;
    toggleMuteBtn.textContent = '🎤 كتم';
    toggleCamBtn.textContent = '📷 الكاميرا';
}

async function createPeerConnection(callId, isCaller) {
    remoteCandidatesQueue = [];
    hasRemoteDescription = false;
    peerConnection = new RTCPeerConnection(rtcConfig);

    if (localStream) {
        localStream.getTracks().forEach(track => {
            peerConnection.addTrack(track, localStream);
        });
    }

    peerConnection.ontrack = (event) => {
        if (event.streams && event.streams[0]) {
            remoteVideoEl.srcObject = event.streams[0];
        }
    };

    const subColName = isCaller ? 'callerCandidates' : 'calleeCandidates';
    peerConnection.onicecandidate = async (event) => {
        if (event.candidate && activeCallId) {
            try {
                await addDoc(collection(db, "calls", callId, subColName), event.candidate.toJSON());
            } catch (e) {}
        }
    };

    const remoteColName = isCaller ? 'calleeCandidates' : 'callerCandidates';
    if (unsubscribeCandidates) unsubscribeCandidates();
    unsubscribeCandidates = onSnapshot(collection(db, "calls", callId, remoteColName), async (snap) => {
        snap.docChanges().forEach(async (change) => {
            if (change.type === 'added') {
                const cand = new RTCIceCandidate(change.doc.data());
                if (hasRemoteDescription && peerConnection) {
                    try { await peerConnection.addIceCandidate(cand); } catch (e) {}
                } else {
                    remoteCandidatesQueue.push(cand);
                }
            }
        });
    });
}

async function startOutCall(isVideo) {
    if (!selectedChatTarget || selectedChatTarget.isGroup) {
        return alert('اختر مستخدماً فردياً لبدء المكالمة.');
    }
    if (activeCallId) {
        return alert('توجد مكالمة جارية بالفعل.');
    }

    try {
        await initLocalMedia(isVideo);
        const callId = 'call_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
        activeCallId = callId;

        setupCallUI({
            name: selectedChatTarget.name,
            avatar: selectedChatTarget.photoURL,
            isVideo,
            statusText: 'جاري الرنين...',
            showAccept: false
        });

        await createPeerConnection(callId, true);
        const offer = await peerConnection.createOffer();
        await peerConnection.setLocalDescription(offer);

        await setDoc(doc(db, "calls", callId), {
            id: callId,
            callerId: currentUserData.uid,
            callerName: currentUserData.name,
            callerAvatar: currentUserData.photoURL,
            calleeId: selectedChatTarget.uid,
            calleeName: selectedChatTarget.name,
            calleeAvatar: selectedChatTarget.photoURL,
            isVideo: Boolean(isVideo),
            status: 'ringing',
            offer: { type: offer.type, sdp: offer.sdp },
            createdAt: Date.now()
        });

        watchActiveCall(callId, true);
    } catch (err) {
        cleanupCallState(false);
        alert('تعذر بدء المكالمة: تأكد من صلاحية الميكروفون والكاميرا في المتصفح أو التطبيق.');
    }
}

function watchActiveCall(callId, isCaller) {
    if (unsubscribeActiveCallDoc) unsubscribeActiveCallDoc();
    unsubscribeActiveCallDoc = onSnapshot(doc(db, "calls", callId), async (docSnap) => {
        if (!docSnap.exists()) {
            cleanupCallState(false);
            return;
        }
        const data = docSnap.data();
        if (data.status === 'ended' || data.status === 'rejected') {
            callStatusLabelEl.textContent = data.status === 'rejected' ? 'تم رفض المكالمة' : 'انتهت المكالمة';
            setTimeout(() => cleanupCallState(false), 900);
            return;
        }
        if (data.status === 'connected') {
            callStatusLabelEl.textContent = 'متصل الآن';
            if (isCaller && data.answer && peerConnection && !hasRemoteDescription) {
                await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
                hasRemoteDescription = true;
                for (const cand of remoteCandidatesQueue) {
                    try { await peerConnection.addIceCandidate(cand); } catch (e) {}
                }
                remoteCandidatesQueue = [];
            }
        }
    });
}

function listenForIncomingCalls() {
    if (!currentUserData?.uid) return;
    if (unsubscribeCalls) unsubscribeCalls();

    unsubscribeCalls = onSnapshot(collection(db, "calls"), (snap) => {
        snap.docChanges().forEach((change) => {
            if (change.type === 'added' || change.type === 'modified') {
                const data = change.doc.data();
                if (
                    data.calleeId === currentUserData.uid &&
                    data.status === 'ringing' &&
                    !activeCallId &&
                    (Date.now() - (data.createdAt || 0) < 60000)
                ) {
                    incomingCallData = data;
                    activeCallId = data.id;
                    setupCallUI({
                        name: data.callerName || 'مستخدم',
                        avatar: data.callerAvatar || selectedAvatarUrl,
                        isVideo: Boolean(data.isVideo),
                        statusText: data.isVideo ? 'مكالمة فيديو واردة...' : 'مكالمة صوتية واردة...',
                        showAccept: true
                    });
                    watchActiveCall(data.id, false);
                }
            }
        });
    }, () => {});
}

acceptCallBtn.onclick = async () => {
    if (!incomingCallData) return;
    const callData = incomingCallData;
    acceptCallBtn.classList.add('hidden');
    callStatusLabelEl.textContent = 'جاري التوصيل...';

    try {
        await initLocalMedia(Boolean(callData.isVideo));
        await createPeerConnection(callData.id, false);

        await peerConnection.setRemoteDescription(new RTCSessionDescription(callData.offer));
        hasRemoteDescription = true;
        for (const cand of remoteCandidatesQueue) {
            try { await peerConnection.addIceCandidate(cand); } catch (e) {}
        }
        remoteCandidatesQueue = [];

        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);

        await updateDoc(doc(db, "calls", callData.id), {
            status: 'connected',
            answer: { type: answer.type, sdp: answer.sdp }
        });
        callStatusLabelEl.textContent = 'متصل الآن';
    } catch (err) {
        cleanupCallState(true);
        alert('تعذر فتح المكالمة: ' + err.message);
    }
};

toggleMuteBtn.onclick = () => {
    if (!localStream) return;
    isMicMuted = !isMicMuted;
    localStream.getAudioTracks().forEach(t => { t.enabled = !isMicMuted; });
    toggleMuteBtn.textContent = isMicMuted ? '🔇 إلغاء الكتم' : '🎤 كتم';
};

toggleCamBtn.onclick = () => {
    if (!localStream) return;
    isCamOff = !isCamOff;
    localStream.getVideoTracks().forEach(t => { t.enabled = !isCamOff; });
    toggleCamBtn.textContent = isCamOff ? '🚫 تشغيل الكاميرا' : '📷 الكاميرا';
};

async function cleanupCallState(notifyRemoteAsRejected) {
    const currentId = activeCallId;
    activeCallId = null;
    incomingCallData = null;

    if (unsubscribeActiveCallDoc) {
        unsubscribeActiveCallDoc();
        unsubscribeActiveCallDoc = null;
    }
    if (unsubscribeCandidates) {
        unsubscribeCandidates();
        unsubscribeCandidates = null;
    }
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }
    if (localStream) {
        localStream.getTracks().forEach(t => t.stop());
        localStream = null;
    }

    localVideoEl.srcObject = null;
    remoteVideoEl.srcObject = null;
    remoteCandidatesQueue = [];
    hasRemoteDescription = false;
    callOverlay.classList.add('hidden');
    acceptCallBtn.classList.add('hidden');

    if (currentId) {
        try {
            await updateDoc(doc(db, "calls", currentId), {
                status: notifyRemoteAsRejected ? 'rejected' : 'ended'
            });
        } catch (e) {}
    }
}

hangupCallBtn.onclick = async () => {
    const isRingingIncoming = Boolean(incomingCallData && !acceptCallBtn.classList.contains('hidden'));
    await cleanupCallState(isRingingIncoming);
};

document.getElementById('voice-call-btn').onclick = () => startOutCall(false);
document.getElementById('video-call-btn').onclick = () => startOutCall(true);

const aiPanel = document.getElementById('mody-ai-panel');
document.getElementById('welcome-ai-btn').onclick = () => aiPanel.classList.toggle('hidden');
document.getElementById('close-ai-panel-btn').onclick = () => aiPanel.classList.add('hidden');

window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault();
        aiPanel.classList.toggle('hidden');
    }
});

document.querySelectorAll('[data-ai-prefix]').forEach(btn => {
    btn.onclick = () => {
        const inp = document.getElementById('ai-prompt-input');
        inp.value = btn.dataset.aiPrefix + inp.value;
        inp.focus();
    };
});

function addAiBubble(text, who) {
    const log = document.getElementById('ai-log');
    const div = document.createElement('div');
    div.className = `ai-bubble ${who}`;
    div.textContent = text;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    return div;
}

document.getElementById('ai-send-btn').onclick = () => {
    const inp = document.getElementById('ai-prompt-input');
    const q = inp.value.trim();
    if (!q) return;
    inp.value = '';
    addAiBubble(q, 'user');
    const reply = getOfflineAutoReplyText(q);
    addAiBubble(reply, 'bot');
};
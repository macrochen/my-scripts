// ==UserScript==
// @name         视频 AI 总结 (B站/YouTube → 多模型)
// @namespace    https://space.bilibili.com/398910090
// @version      1.9.7
// @author       Ace & Macro
// @description  B站：抓字幕并在新标签页打开所选 AI（DeepSeek/ChatGPT/Kimi/豆包/千问/元宝）自动总结；YouTube：首页及相关视频列表卡片悬停即可总结，可在 Google AI 模式、Google AI Studio 与 Gemini Skill 之间切换。
// @match        *://*.bilibili.com/video/*
// @match        *://*.bilibili.com/bangumi/play/*
// @match        https://www.youtube.com/*
// @match        https://youtube.com/*
// @match        https://www.google.com/search*
// @match        https://gemini.google.com/*
// @match        https://chat.deepseek.com/*
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @match        https://www.kimi.com/*
// @match        https://kimi.com/*
// @match        https://kimi.moonshot.cn/*
// @match        https://www.doubao.com/*
// @match        https://doubao.com/*
// @match        https://www.qianwen.com/*
// @match        https://qianwen.com/*
// @match        https://tongyi.aliyun.com/*
// @match        https://yuanbao.tencent.com/*
// @icon         https://www.bilibili.com/favicon.ico
// @updateURL    https://raw.githubusercontent.com/macrochen/my-scripts/main/userscripts/video-ai-summary-multi.user.js
// @downloadURL  https://raw.githubusercontent.com/macrochen/my-scripts/main/userscripts/video-ai-summary-multi.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @grant        GM_setClipboard
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        unsafeWindow
// @connect      api.bilibili.com
// @connect      *.bilibili.com
// @connect      aisubtitle.hdslb.com
// @connect      i0.hdslb.com
// @connect      i1.hdslb.com
// @connect      i2.hdslb.com
// @connect      i3.hdslb.com
// @connect      s1.hdslb.com
// @connect      s2.hdslb.com
// @connect      *.hdslb.com
// @run-at       document-start
// @noframes
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    const TASK_KEYS = {
        bilibili: 'VIDEO_AI_SUMMARY_TASK_BILIBILI'
    };

    // Google AI 模式任务队列：{ [videoUrl]: { prompt, timestamp } }
    // 按视频链接分键：列表页连点多个视频总结时不会互相覆盖
    const GOOGLE_TASKS_KEY = 'VIDEO_AI_SUMMARY_GOOGLE_TASKS';
    const GOOGLE_LEGACY_KEYS = [
        'VIDEO_AI_SUMMARY_TASK_GOOGLE',   // 旧版单 key 任务
        'VIDEO_AI_SUMMARY_GOOGLE_QUERY'   // 旧版短查询替换
    ];

    // Gemini Skill 任务队列：{ [videoId]: { prompt, videoUrl, timestamp } }
    // Skill 自带指令，所以 prompt 只有「@技能名 + 视频链接」两行。
    // 任务走 GM 字典，URL 上只留一个短视频 ID 做认领标记，避免把长内容塞进地址栏。
    const GEM_TASKS_KEY = 'VIDEO_AI_SUMMARY_GEM_TASKS';
    const GEM_TASK_PARAM = 'vai_gem';
    // 普通对话页即可，Skill 用 @ 唤起，不再需要 /gem/xxxx 这种专属地址
    const GEM_BASE_URL = 'https://gemini.google.com/app';
    // 必须和 Gemini 技能库里显示的名字完全一致，否则 @ 列表选不中
    const GEM_SKILL_NAME = '油管视频总结专家';

    const PROVIDER_KEY = 'VIDEO_AI_SUMMARY_PROVIDER';

    // YouTube 总结目标：单独存一个 key，和 B 站的 PROVIDER_KEY 互不干扰
    const YT_TARGET_KEY = 'VIDEO_AI_SUMMARY_YT_TARGET';
    const DEFAULT_YT_TARGET_ID = 'ai-mode';
    const YT_TARGETS = [
        {
            id: 'ai-mode',
            name: 'Google AI 模式',
            // 完整提示词直接进 q，打开即按提示词运行
            buildUrl: ({ prompt }) => buildGoogleAiModeUrl(prompt)
        },
        {
            id: 'ai-studio',
            name: 'Google AI Studio',
            // 官方 ?prompt= 只预填输入框，用户手动点 Run。
            // 用 encodeURIComponent 保证空格是 %20 而不是 +，避免页面解析出加号
            buildUrl: ({ prompt }) =>
                'https://aistudio.google.com/u/0/prompts/new_chat?pli=1&prompt=' + encodeURIComponent(prompt)
        },
        {
            id: 'gem',
            name: 'Gemini Skill',
            // Skill 自带指令：只发「@技能名 + 视频链接」（不拼 LINK_SUMMARY_PROMPT）
            buildPrompt: (videoUrl) => buildSkillPrompt(videoUrl),
            // 认领标记必须是视频链接里的 ID，所以这里要的是 videoUrl，不是拼好的提示词
            buildUrl: ({ videoUrl }) => buildGemUrl(videoUrl)
        }
    ];

    const TASK_TTL = 5 * 60 * 1000; // 待发送内容有效期：5 分钟
    const DEBUG = false;

    // 想新增模型时，只需要在 PROVIDERS 里加一项
    const PROVIDERS = [
        {
            id: 'deepseek',
            name: 'DeepSeek',
            url: 'https://chat.deepseek.com/',
            hosts: ['chat.deepseek.com'],
            inputSelectors: ['textarea#chat-input', '#chat-input', 'textarea', 'div[contenteditable="true"]'],
            sendSelectors: [
                'button[aria-label*="发送"]',
                'button[aria-label*="Send"]',
                'button[data-testid="send-button"]',
                'button[type="submit"]'
            ]
        },
        {
            id: 'chatgpt',
            name: 'ChatGPT',
            url: 'https://chatgpt.com/',
            hosts: ['chatgpt.com', 'chat.openai.com'],
            inputSelectors: [
                '#prompt-textarea',
                'textarea#prompt-textarea',
                'div#prompt-textarea[contenteditable="true"]',
                'div.ProseMirror[contenteditable="true"]',
                'textarea'
            ],
            sendSelectors: [
                'button[data-testid="send-button"]',
                'button[aria-label*="Send prompt"]',
                'button[aria-label*="Send"]',
                'button[aria-label*="发送"]',
                'button[type="submit"]'
            ]
        },
        {
            id: 'kimi',
            name: 'Kimi',
            url: 'https://www.kimi.com/',
            hosts: ['kimi.com', 'www.kimi.com', 'kimi.moonshot.cn'],
            inputSelectors: ['div[contenteditable="true"]', '[role="textbox"]', 'textarea'],
            sendSelectors: [
                'button[aria-label*="发送"]',
                'button[aria-label*="Send"]',
                'button[type="submit"]',
                '[class*="send"]'
            ]
        },
        {
            id: 'doubao',
            name: '豆包',
            url: 'https://www.doubao.com/chat/',
            hosts: ['doubao.com', 'www.doubao.com'],
            inputSelectors: ['textarea', 'div[contenteditable="true"]', '[role="textbox"]'],
            sendSelectors: [
                'button[data-testid="chat_input_send_button"]',
                'button[aria-label*="发送"]',
                'button[aria-label*="Send"]',
                'button[type="submit"]',
                '[class*="send"]'
            ]
        },
        {
            id: 'qianwen',
            name: '通义千问',
            url: 'https://www.qianwen.com/',
            hosts: ['qianwen.com', 'www.qianwen.com', 'tongyi.aliyun.com'],
            inputSelectors: ['textarea', 'div[contenteditable="true"]', '[role="textbox"]'],
            sendSelectors: [
                'button[aria-label*="发送"]',
                'button[aria-label*="Send"]',
                'button[type="submit"]',
                '[class*="send"]'
            ]
        },
        {
            id: 'yuanbao',
            name: '元宝',
            url: 'https://yuanbao.tencent.com/chat',
            hosts: ['yuanbao.tencent.com'],
            inputSelectors: [
                '.ql-editor.ql-blank',
                '.ql-editor',
                '.message-input',
                'textarea[placeholder*="输入"]',
                'div[contenteditable="true"]',
                'textarea'
            ],
            sendSelectors: [
                '#yuanbao-send-btn',
                'button[class*="send"]',
                'button[aria-label*="发送"]',
                'button[aria-label*="Send"]',
                'button[type="submit"]'
            ]
        }
    ];

    const DEFAULT_PROVIDER_ID = 'deepseek';

    // 让旧的两份单模型脚本自动停用，避免重复按钮
    try { window.__VIDEO_AI_SUMMARY_MULTI__ = true; } catch (e) { /* ignore */ }
    try {
        if (typeof unsafeWindow !== 'undefined') unsafeWindow.__VIDEO_AI_SUMMARY_MULTI__ = true;
    } catch (e) { /* ignore */ }
    try {
        const markMultiScript = () => {
            try {
                if (document.documentElement) document.documentElement.dataset.videoAiSummaryMulti = '1';
            } catch (e) { /* ignore */ }
        };
        markMultiScript();
        whenDomReady(markMultiScript);
    } catch (e) { /* ignore */ }

    const SUMMARY_PROMPT = `请把我给定的内容（文字/视频）总结成一个"读完能记住"的版本。

不是做摘要，是用你自己的话把这个东西重新讲一遍。讲完之后，别人应该能记住核心观点，还能复述出一两个关键细节。

# 怎么写

1. 先找到全文的一条主线。所有内容围绕这条线展开，偏离主线的素材直接扔掉。
2. 沿着主线，挑出几个真正值得记住的点。每个点讲清楚：它在说什么、凭什么值得信。
3. 细节不要全删。有画面感的例子、反常识的事实、作者自己说的原话，如果它能帮人记住观点，就留着。每个重点最多留一个这样的细节，不要贪多。
4. 一段只说一件事。观点是一段，例子是一段，结论是一段。宁可多分段，不要挤成一堵墙。
5. 如果是网页内容，在开头写上标题和原文链接。

# 不要做的事

- 不要加"解释："、"举例："、"关系："、"小结："这类标签。你在讲东西，不是在填表。
- 不要用生硬的栏目标题把内容切成块。可以有结构，但不要让人看到骨架。
- 不要为了工整而凑排比、凑对仗。
- 不要在结尾写"总而言之"然后把前面说过的话再说一遍。
- 不要用这些词："底层逻辑"、"认知升级"、"本质上"（一篇里最多出现1次）、"深度"、"维度"、"赋能"、"颗粒度"。
- 不要用破折号（——）。

# 补一段"但是"（仅在需要时）

如果原文是在表达一个观点、给一个建议、或者论证一件事，总结写完之后，补一小段提醒：
- 这个观点成立的前提是什么？换个场景还成立吗？
- 读者最容易把什么当成绝对真理，但其实是有条件的？

只在确实有值得说的时候写，写两三句就够。不要硬挑刺，不要为了显得"批判性思维"而强行唱反调。

# 抛几个问题

最后扔三四个值得接着想的问题。目的不是考记忆力，而是帮读者把内容接到自己的经验上。

要求很简单：每个问题都得让人真的停下来想一想，不能是搜一下就有答案的。比如：
- 内容里没有明说、但整个论证其实站在上面的那个前提，把它翻出来问
- 把观点放到一个完全相反的场景里，看看还能不能站住
- 跟读者自己正在做的事或正在纠结的决定挂上钩

问的语气随意一点，像聊完天顺嘴说的，不要像出考题。

# 语言

- 简体中文。
- 像在跟人说话，不像在写报告。
- 平实、干净。不用刻意幽默，不用刻意深刻。把事情说清楚就是最好的风格。`;

    // Google AI 模式（AI Mode）专用提示词：不喂字幕，直接让 AI 看视频链接
    const LINK_SUMMARY_PROMPT = `请把我给定的视频链接({{URL}})的内容总结成一个"读完能记住"的版本。

不是做摘要，是用你自己的话把这个东西重新讲一遍。讲完之后，别人应该能记住核心观点，还能复述出一两个关键细节。

# 怎么写

1. 先找到全文的一条主线。所有内容围绕这条线展开，偏离主线的素材直接扔掉。
2. 沿着主线，挑出几个真正值得记住的点。每个点讲清楚：它在说什么、凭什么值得信。
3. 细节不要全删。有画面感的例子、反常识的事实、作者自己说的原话，如果它能帮人记住观点，就留着。每个重点最多留一个这样的细节，不要贪多。
4. 一段只说一件事。观点是一段，例子是一段，结论是一段。宁可多分段，不要挤成一堵墙。
5. 如果是网页内容，在开头写上标题和原文链接。

# 不要做的事

- 不要加"解释："、"举例："、"关系："、"小结："这类标签。你在讲东西，不是在填表。
- 不要用生硬的栏目标题把内容切成块。可以有结构，但不要让人看到骨架。
- 不要为了工整而凑排比、凑对仗。
- 不要在结尾写"总而言之"然后把前面说过的话再说一遍。
- 不要用这些词："底层逻辑"、"认知升级"、"本质上"（一篇里最多出现1次）、"深度"、"维度"、"赋能"、"颗粒度"。
- 不要用破折号（——）。

# 补一段"但是"（仅在需要时）

如果原文是在表达一个观点、给一个建议、或者论证一件事，总结写完之后，补一小段提醒：
- 这个观点成立的前提是什么？换个场景还成立吗？
- 读者最容易把什么当成绝对真理，但其实是有条件的？

只在确实有值得说的时候写，写两三句就够。不要硬挑刺，不要为了显得"批判性思维"而强行唱反调。

# 抛几个问题

最后扔三四个值得接着想的问题。目的不是考记忆力，而是帮读者把内容接到自己的经验上。

要求很简单：每个问题都得让人真的停下来想一想，不能是搜一下就有答案的。比如：
- 内容里没有明说、但整个论证其实站在上面的那个前提，把它翻出来问
- 把观点放到一个完全相反的场景里，看看还能不能站住
- 跟读者自己正在做的事或正在纠结的决定挂上钩

问的语气随意一点，像聊完天顺嘴说的，不要像出考题。

# 语言

- 简体中文。
- 像在跟人说话，不像在写报告。
- 平实、干净。不用刻意幽默，不用刻意深刻。把事情说清楚就是最好的风格。`;

    const HOST = location.hostname;
    const IS_GEMINI_HOST = /(^|\.)gemini\.google\.com$/.test(HOST);
    let googleAiModeRunning = false;
    let gemTaskRunning = false;

    // Gemini 是 SPA，加载后可能用 history API 改掉地址栏参数。
    // 所以在 document-start 就把认领标记读进内存，后面不依赖 location.search。
    const GEM_TASK_TOKEN = (() => {
        if (!IS_GEMINI_HOST) return '';
        try {
            return new URLSearchParams(location.search).get(GEM_TASK_PARAM) || '';
        } catch (e) {
            return '';
        }
    })();

    // 复用「等输入框 → 填充 → 找发送按钮/回车」这套通用逻辑，
    // 只把 Gemini 自己的选择器换掉。
    const GEM_PROVIDER = {
        name: 'Gemini Skill',
        inputSelectors: [
            'div[contenteditable="true"][role="textbox"]',
            'textarea[aria-label]',
            'div[contenteditable="true"]',
            '.ql-editor[contenteditable="true"]'
        ],
        sendSelectors: [
            'button[aria-label*="Send message"]',
            'button[aria-label*="Send"]',
            'button[aria-label*="send"]',
            'button[aria-label*="发送"]'
        ]
    };

    // 技能 @ 列表的候选容器：不同版本用了 listbox / menu / autocomplete 几套写法。
    // 必须放在分支派发之前——脚本在 Gemini/YouTube 分支都会 return，
    // return 之后的 const 不会初始化，运行期再引用就是 TDZ 报错。
    const SKILL_MENTION_SELECTORS = [
        '[role="listbox"] [role="option"]',
        '[role="menu"] [role="menuitem"]',
        'mat-option',
        '[data-test-id*="mention"] [role="option"]',
        '[data-test-id*="mention"] li',
        '[class*="mention"] [role="option"]',
        '[class*="mention"] li',
        '[class*="autocomplete"] li',
        '[class*="suggestion"] li'
    ];

    // 「像不像弹层」的关键字，同样必须在分支派发之前声明（TDZ）
    const MENTION_LAYER_HINT = /(menu|popup|overlay|suggest|mention|autocomplete|dropdown|listbox|picker|skill)/i;

    // ================================================================
    //  AI 模型页面分支
    // ================================================================
    const currentProvider = getProviderByHost(HOST);
    if (currentProvider) {
        whenDomReady(() => setTimeout(() => runProviderPage(currentProvider), 0));
        return;
    }

    // ================================================================
    //  B 站分支
    // ================================================================
    if (/(^|\.)bilibili\.com$/.test(HOST)) {
        // 尽早挂上网络拦截，避免自动加载字幕时错过请求
        installNetworkInterception();
        whenDomReady(() => setTimeout(runBilibili, 0));
    }

    // ================================================================
    //  YouTube 分支
    // ================================================================
    if (/(^|\.)youtube\.com$/.test(HOST)) {
        whenDomReady(() => setTimeout(runYouTube, 0));
    }

    // ================================================================
    //  Gemini Skill 分支（只处理带本脚本认领标记的 Gemini 页）
    //  gemini.google.com 也匹配 google.com 后缀，所以必须放在 AI 模式分支之前
    // ================================================================
    if (IS_GEMINI_HOST) {
        whenDomReady(() => setTimeout(runGeminiGem, 0));
        return;
    }

    // ================================================================
    //  Google AI 模式分支（只处理 udm=50 的搜索页）
    // ================================================================
    if (/(^|\.)google\.com$/.test(HOST) && isGoogleAiModePage()) {
        whenDomReady(() => setTimeout(runGoogleAiMode, 0));
        return;
    }

    // ================================================================
    //  通用工具
    // ================================================================
    function whenDomReady(fn) {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', fn, { once: true });
        } else {
            fn();
        }
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function log(...args) {
        if (DEBUG) console.log('[视频AI]', ...args);
    }

    function getProviderById(id) {
        return PROVIDERS.find(item => item.id === id) || null;
    }

    function getProviderByHost(hostname) {
        return PROVIDERS.find(provider =>
            provider.hosts.some(host => hostname === host || hostname.endsWith('.' + host))
        ) || null;
    }

    function getSelectedProvider() {
        let id = DEFAULT_PROVIDER_ID;
        try { id = GM_getValue(PROVIDER_KEY, DEFAULT_PROVIDER_ID); } catch (e) { /* ignore */ }
        return getProviderById(id) || getProviderById(DEFAULT_PROVIDER_ID);
    }

    function setSelectedProvider(id) {
        if (!getProviderById(id)) return;
        try { GM_setValue(PROVIDER_KEY, id); } catch (e) { /* ignore */ }
    }

    function getSelectedYTTarget() {
        let id = DEFAULT_YT_TARGET_ID;
        try { id = GM_getValue(YT_TARGET_KEY, DEFAULT_YT_TARGET_ID); } catch (e) { /* ignore */ }
        return YT_TARGETS.find(target => target.id === id) || YT_TARGETS[0];
    }

    function setSelectedYTTarget(id) {
        if (!YT_TARGETS.some(target => target.id === id)) return;
        try { GM_setValue(YT_TARGET_KEY, id); } catch (e) { /* ignore */ }
    }

    // options 省略时是 B 站的 6 家模型；传 YT_TARGETS 时是 YouTube 的三个总结目标
    function createProviderSelect(currentId, onChange, options) {
        const list = options || PROVIDERS;
        const select = document.createElement('select');
        select.className = 'video-ai-summary-select';
        select.title = options ? '选择总结目标' : '选择 AI 模型';

        list.forEach(provider => {
            const option = document.createElement('option');
            option.value = provider.id;
            option.textContent = provider.name;
            select.appendChild(option);
        });

        select.value = currentId;
        const stop = (event) => event.stopPropagation();
        ['click', 'mousedown', 'keydown'].forEach(type => select.addEventListener(type, stop));
        select.addEventListener('change', () => onChange(select.value));
        return select;
    }

    function openProviderTab(provider) {
        if (!provider) return;
        try {
            if (typeof GM_openInTab === 'function') {
                GM_openInTab(provider.url, { active: true, insert: true });
                return;
            }
        } catch (e) {
            log('GM_openInTab 失败，回退 window.open', e);
        }
        // 兜底。注意：异步点击后可能被浏览器拦截。
        window.open(provider.url, '_blank');
    }

    function buildGoogleUrl(query, extra) {
        const params = new URLSearchParams();
        params.set('q', query);
        if (extra) {
            extra.split('&').filter(Boolean).forEach(pair => {
                const index = pair.indexOf('=');
                if (index > 0) params.set(pair.slice(0, index), pair.slice(index + 1));
            });
        }
        params.set('hl', 'zh-CN');
        return 'https://www.google.com/search?' + params.toString();
    }

    // 通用「新开总结标签页」封装（AI 模式和 AI Studio 共用）
    function openSummaryTab(url) {
        try {
            if (typeof GM_openInTab === 'function') {
                GM_openInTab(url, { active: true, insert: true });
                return;
            }
        } catch (e) {
            log('GM_openInTab 失败，回退 window.open', e);
        }
        window.open(url, '_blank');
    }

    // 完整提示词直接进 q：AI 模式一打开就按我们的提示词跑，页面脚本只做兜底修补
    function buildGoogleAiModeUrl(prompt) {
        const params = new URLSearchParams();
        params.set('q', prompt);
        params.set('udm', '50');
        params.set('aep', '42');
        params.set('hl', 'zh-CN');
        return 'https://www.google.com/search?' + params.toString();
    }

    function queueGoogleTask(videoUrl, prompt) {
        let tasks = {};
        try { tasks = GM_getValue(GOOGLE_TASKS_KEY, {}); } catch (e) { tasks = {}; }
        if (!tasks || typeof tasks !== 'object' || Array.isArray(tasks)) tasks = {};

        const now = Date.now();
        Object.keys(tasks).forEach(key => {
            const task = tasks[key];
            if (!task || !task.prompt || now - (Number(task.timestamp) || 0) > TASK_TTL) {
                delete tasks[key];
            }
        });

        tasks[videoUrl] = { prompt: prompt, timestamp: now };
        try { GM_setValue(GOOGLE_TASKS_KEY, tasks); } catch (e) { /* ignore */ }
    }

    function getYouTubeVideoId(url) {
        try { return new URL(url).searchParams.get('v') || ''; } catch (e) { return ''; }
    }

    // 从任意文本里捞出一条 YouTube 视频链接（提示词里混着 @技能名 也能捞出来）
    function extractYouTubeUrl(text) {
        const match = /https?:\/\/(?:www\.)?youtube\.com\/watch\?[^\s'"]+/.exec(String(text || ''));
        return match ? match[0] : '';
    }

    // 取不到 videoId 时退化成短哈希，别把整段提示词塞进地址栏
    function shortHash(text) {
        let hash = 0;
        for (let i = 0; i < text.length; i++) {
            hash = (hash * 31 + text.charCodeAt(i)) | 0;
        }
        return Math.abs(hash).toString(36);
    }

    // URL 上只带这个短标记，长内容一律走 GM 字典
    function gemTaskToken(videoUrl) {
        const id = getYouTubeVideoId(videoUrl);
        if (id) return id;
        return 'h' + shortHash(String(videoUrl || ''));
    }

    // 传视频链接、或传整段提示词都能正确取出标记
    function buildGemUrl(input) {
        const videoUrl = extractYouTubeUrl(input) || String(input || '');
        return GEM_BASE_URL + '?' + GEM_TASK_PARAM + '=' + encodeURIComponent(gemTaskToken(videoUrl));
    }

    // Gemini 技能调用格式：@技能名 + 换行 + 视频链接（和手动输入的姿势保持一致）
    function buildSkillPrompt(videoUrl) {
        return '@' + GEM_SKILL_NAME + '\n' + videoUrl;
    }

    function cleanGemTasks(tasks, now) {
        if (!tasks || typeof tasks !== 'object' || Array.isArray(tasks)) return {};
        Object.keys(tasks).forEach(key => {
            const task = tasks[key];
            if (!task || !task.prompt || now - (Number(task.timestamp) || 0) > TASK_TTL) {
                delete tasks[key];
            }
        });
        return tasks;
    }

    function queueGemTask(videoUrl, prompt) {
        let tasks = {};
        try { tasks = GM_getValue(GEM_TASKS_KEY, {}); } catch (e) { tasks = {}; }
        tasks = cleanGemTasks(tasks, Date.now());
        tasks[gemTaskToken(videoUrl)] = {
            prompt: prompt,
            videoUrl: videoUrl,
            timestamp: Date.now()
        };
        try { GM_setValue(GEM_TASKS_KEY, tasks); } catch (e) { /* ignore */ }
    }

    // 只读任务：拿到就留着，等确认发出去再删。
    // 这样 Gemini 页面中途刷新/重定向，脚本重新跑一次还能接着做，不会白丢一次点击。
    function peekGemTask(token) {
        let tasks = null;
        try { tasks = GM_getValue(GEM_TASKS_KEY, {}); } catch (e) { return null; }
        tasks = cleanGemTasks(tasks, Date.now());
        try { GM_setValue(GEM_TASKS_KEY, tasks); } catch (e) { /* ignore */ }
        return tasks[token] || null;
    }

    function confirmGemTaskDone(token) {
        let tasks = null;
        try { tasks = GM_getValue(GEM_TASKS_KEY, {}); } catch (e) { return; }
        tasks = cleanGemTasks(tasks, Date.now());
        if (tasks[token]) delete tasks[token];
        try { GM_setValue(GEM_TASKS_KEY, tasks); } catch (e) { /* ignore */ }
    }

    // YouTube 统一入口：播放页按钮和列表卡片按钮都走这里，videoUrl 由调用方显式传入
    async function sendYouTubeSummary(videoUrl) {
        if (!videoUrl) throw new Error('没有拿到视频链接');

        const target = getSelectedYTTarget();
        // Gemini Skill 自带指令，只送「@技能名 + 链接」；其余目标仍用完整提示词
        const payload = typeof target.buildPrompt === 'function'
            ? target.buildPrompt(videoUrl)
            : LINK_SUMMARY_PROMPT.replace(/{{URL}}/g, videoUrl);

        // AI 模式：完整提示词已随 q 送达，这里只存一份兜底任务（Google 页截断时修补用）
        // AI Studio：纯 URL 预填，不需要任务字典
        // Gemini Skill：Gemini 不认 URL 参数，由页面脚本从 GM 字典认领
        if (target.id === 'ai-mode') queueGoogleTask(videoUrl, payload);
        if (target.id === 'gem') queueGemTask(videoUrl, payload);

        // 三个目标都留一份剪贴板兜底；Skill 唤起失效时手动粘贴即可
        try {
            if (typeof GM_setClipboard === 'function') GM_setClipboard(payload, 'text');
        } catch (e) { /* ignore */ }

        // 提示词和视频链接分开传：Gemini Skill 的认领标记取自 videoUrl，
        // 其余目标用 prompt（之前只传 payload，导致 Skill 的 URL 里塞进了整段提示词）
        const url = target.buildUrl({ prompt: payload, videoUrl });
        await sleep(120);
        openSummaryTab(url);
        console.info('[视频AI] 已打开 ' + target.name + ':', url);
    }

    // ================================================================
    //  B 站：网络拦截
    // ================================================================
    let interceptedSubtitleUrls = []; // [{ url, timestamp }]
    let lastPageKey = '';
    let pageKeyStartedAt = 0;
    let summaryButton = null;
    let summaryWrap = null;
    let providerSelect = null;
    let isRunning = false;

    function installNetworkInterception() {
        hookXhr(window);
        hookFetch(window);

        try {
            if (typeof unsafeWindow !== 'undefined' && unsafeWindow !== window) {
                hookXhr(unsafeWindow);
                hookFetch(unsafeWindow);
            }
        } catch (e) { /* ignore */ }
    }

    function hookXhr(win) {
        try {
            const proto = win.XMLHttpRequest && win.XMLHttpRequest.prototype;
            if (!proto || proto.__biliSummaryHooked) return;
            proto.__biliSummaryHooked = true;

            const originalOpen = proto.open;
            proto.open = function (method, url) {
                const urlText = url ? String(url) : '';
                try {
                    this.__biliAiSummaryUrl = urlText;
                    if (urlText && isSubtitleFileUrl(urlText)) {
                        recordSubtitleUrl(urlText);
                    }
                } catch (e) { /* ignore */ }
                return originalOpen.apply(this, arguments);
            };

            const originalSend = proto.send;
            proto.send = function () {
                try {
                    const urlText = this.__biliAiSummaryUrl || '';
                    if (urlText && isSubtitleListApiUrl(urlText)) {
                        this.addEventListener('load', function () {
                            try {
                                extractSubtitleUrlsFromResponse(this.responseText);
                            } catch (e) { /* ignore */ }
                        });
                    }
                } catch (e) { /* ignore */ }
                return originalSend.apply(this, arguments);
            };
        } catch (e) { /* ignore */ }
    }

    function hookFetch(win) {
        try {
            const originalFetch = win.fetch;
            if (typeof originalFetch !== 'function' || originalFetch.__biliSummaryHooked) return;

            const wrapped = function (input) {
                let urlText = '';
                try {
                    urlText = typeof input === 'string'
                        ? input
                        : ((input && input.url) || '');
                    if (urlText && isSubtitleFileUrl(urlText)) {
                        recordSubtitleUrl(urlText);
                    }
                } catch (e) { /* ignore */ }

                const result = originalFetch.apply(this, arguments);

                // 播放器请求字幕列表时，顺便从它的响应里把字幕 CDN 地址捞出来
                if (urlText && isSubtitleListApiUrl(urlText)) {
                    try {
                        return result.then(response => {
                            try {
                                const clone = response.clone();
                                clone.text()
                                    .then(text => extractSubtitleUrlsFromResponse(text))
                                    .catch(() => {});
                            } catch (e) { /* ignore */ }
                            return response;
                        });
                    } catch (e) { /* 返回原始 Promise */ }
                }

                return result;
            };

            wrapped.__biliSummaryHooked = true;
            win.fetch = wrapped;
        } catch (e) { /* ignore */ }
    }

    function recordSubtitleUrl(url) {
        const normalized = String(url || '').replace(/^https?:/, '');
        if (!normalized) return;

        // 去重并把最近出现的移到末尾
        const index = interceptedSubtitleUrls.findIndex(item => item.url === normalized);
        if (index !== -1) interceptedSubtitleUrls.splice(index, 1);

        interceptedSubtitleUrls.push({
            url: normalized,
            timestamp: Date.now(),
            pageKey: location.pathname + location.search
        });
        if (interceptedSubtitleUrls.length > 50) interceptedSubtitleUrls.shift();
    }

    function isSubtitleFileUrl(url) {
        if (!url) return false;
        if (url.includes('api.bilibili.com') || url.includes('data.bilibili.com')) return false;
        const isSubtitle = url.includes('subtitle') || url.includes('aisubtitle');
        return isSubtitle && (url.includes('auth_key') || url.includes('.json') || url.includes('/bfs/'));
    }

    function isAiSubtitleUrl(url) {
        return /(?:ai_subtitle|aisubtitle)/i.test(String(url || ''));
    }

    // B 站 AI 字幕 URL 形如 /ai_subtitle/prod/<aid><cid><hash>?auth_key=...
    // 用当前视频的 aid+cid 过滤掉上一支视频/缓存里残留的字幕地址
    function isSubtitleUrlForCurrentVideo(url, ctx) {
        if (!url) return false;
        if (!isAiSubtitleUrl(url)) return true; // 用户上传字幕没有 aid/cid 前缀，无法按此过滤
        if (!ctx || ctx.epId) return true;      // 番剧 URL 前缀格式未确认，不做强过滤
        if (!ctx.aid || !ctx.cid) return true;  // 缺少 id 时无法判断

        const match = String(url).match(/\/ai_subtitle\/prod\/([^?]+)/i) ||
                      String(url).match(/\/ai_subtitle\/([^?]+)/i);
        if (!match) return true;

        const pathId = match[1];
        if (!/^\d{10,}/.test(pathId)) return true;

        const aid = String(ctx.aid);
        const cid = String(ctx.cid);
        if (pathId.startsWith(aid + cid)) return true;

        // 兼容 aid/cid 之间带分隔符的格式
        return pathId.includes(aid) && pathId.includes(cid);
    }

    function isSubtitleListApiUrl(url) {
        if (!url || !url.includes('api.bilibili.com')) return false;
        return url.includes('/x/v2/subtitle/') ||
            url.includes('/x/player/v2') ||
            url.includes('/x/player/wbi/v2');
    }

    function extractSubtitleUrlsFromResponse(text) {
        if (!text) return;

        let json = null;
        try {
            json = JSON.parse(String(text).replace(/^\uFEFF/, ''));
        } catch (e) {
            return; // 可能是 protobuf / 非 JSON 响应
        }

        const data = json && json.data;
        if (!data) return;

        const subtitles = [];
        if (data.subtitle && Array.isArray(data.subtitle.subtitles)) {
            subtitles.push(...data.subtitle.subtitles);
        }
        if (Array.isArray(data.subtitles)) {
            subtitles.push(...data.subtitles);
        }

        subtitles.forEach(item => {
            if (item && item.subtitle_url) recordSubtitleUrl(item.subtitle_url);
        });
    }

    // 从拦截记录 + 页面内联脚本中收集字幕地址，最新的优先
    function getSubtitleUrls() {
        const result = [];
        const seen = new Set();
        const currentPageKey = location.pathname + location.search;

        const add = (raw) => {
            if (!raw) return;
            const normalized = String(raw).replace(/^https?:/, '');
            if (!normalized || seen.has(normalized) || !isSubtitleFileUrl(normalized)) return;
            seen.add(normalized);
            result.push('https:' + normalized);
        };

        for (let i = interceptedSubtitleUrls.length - 1; i >= 0; i--) {
            const item = interceptedSubtitleUrls[i];
            if (item.pageKey && item.pageKey !== currentPageKey) continue;
            add(item.url);
        }

        // 兜底：浏览器已经请求过的资源里找字幕地址（即使请求发生在脚本注入之前）
        try {
            if (typeof performance !== 'undefined' && performance.getEntriesByType) {
                const entries = performance.getEntriesByType('resource') || [];
                for (let i = entries.length - 1; i >= 0; i--) {
                    const entry = entries[i];
                    const name = entry && entry.name;
                    if (!name) continue;
                    // SPA 切视频后 performance 里仍有上一支视频的资源，按页面切换时间过滤
                    if (pageKeyStartedAt > 0 && Number(entry.startTime) > 0 &&
                        Number(entry.startTime) < pageKeyStartedAt - 1500) {
                        continue;
                    }
                    add(name);
                }
            }
        } catch (e) { /* ignore */ }

        try {
            const scripts = document.querySelectorAll('script');
            scripts.forEach(script => {
                const content = script.textContent;
                if (!content) return;
                const matches = content.match(/https?:\/\/[^\s"']*(?:subtitle|ai_subtitle)[^\s"']*auth_key=[^\s"']*/g);
                if (matches) matches.forEach(add);
            });
        } catch (e) { /* ignore */ }

        return result;
    }

    // ================================================================
    //  B 站：视频信息
    // ================================================================
    function getPageState() {
        try {
            if (typeof unsafeWindow !== 'undefined' && unsafeWindow.__INITIAL_STATE__) {
                return unsafeWindow.__INITIAL_STATE__;
            }
        } catch (e) { /* ignore */ }
        try {
            return window.__INITIAL_STATE__ || null;
        } catch (e) {
            return null;
        }
    }

    function getVideoContext() {
        const ctx = { bvid: '', aid: '', cid: '', epId: '', stateTitle: '', stateAuthor: '' };
        const state = getPageState();
        const p = parseInt(new URLSearchParams(location.search).get('p') || '1', 10) || 1;

        // URL 中的标识优先，避免番剧切集 / 多 P 切换后 __INITIAL_STATE__ 残留旧数据
        const bvidMatch = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/);
        if (bvidMatch) ctx.bvid = bvidMatch[1];

        const epMatch = location.pathname.match(/\/bangumi\/play\/ep(\d+)/);
        if (epMatch) ctx.epId = epMatch[1];
        if (!ctx.epId) {
            const epQuery = new URLSearchParams(location.search).get('ep_id');
            if (epQuery && /^\d+$/.test(epQuery)) ctx.epId = epQuery;
        }

        try {
            const vd = state && state.videoData;
            const sameVideo = vd && (!ctx.bvid || !vd.bvid || vd.bvid === ctx.bvid);
            if (vd && sameVideo) {
                ctx.bvid = ctx.bvid || vd.bvid || '';
                ctx.aid = vd.aid || '';
                const pages = Array.isArray(vd.pages) ? vd.pages : [];
                const page = pages.find(item => Number(item.page) === p) || pages[0];
                ctx.cid = (page && page.cid) || vd.cid || '';
                ctx.stateTitle = vd.title || '';
                ctx.stateAuthor = (vd.owner && vd.owner.name) || '';
                if (page && page.part && pages.length > 1) {
                    ctx.stateTitle = `${ctx.stateTitle} - P${page.page} ${page.part}`;
                }
            }
        } catch (e) { /* ignore */ }

        try {
            const ep = state && state.epInfo;
            const sameEpisode = ep && (!ctx.epId || !ep.id || String(ep.id) === ctx.epId);
            if (ep && sameEpisode) {
                ctx.bvid = ctx.bvid || ep.bvid || '';
                ctx.aid = ctx.aid || ep.aid || '';
                ctx.cid = ctx.cid || ep.cid || '';
                const media = (state && state.mediaInfo) || {};
                const epTitle = ep.title || ep.long_title || '';
                const mediaTitle = media.title || '';
                if (!ctx.stateTitle) {
                    ctx.stateTitle = (mediaTitle && epTitle)
                        ? `${mediaTitle} - ${epTitle}`
                        : (mediaTitle || epTitle);
                }
                ctx.stateAuthor = ctx.stateAuthor ||
                    (media.upInfo && media.upInfo.uname) ||
                    (ep.upInfo && ep.upInfo.uname) || '';
            }
        } catch (e) { /* ignore */ }

        return ctx;
    }

    function getMediaMetadata(ctx) {
        const pickText = (selectors) => {
            for (const selector of selectors) {
                try {
                    const el = document.querySelector(selector);
                    const text = el && el.textContent ? el.textContent.trim() : '';
                    if (text) return text;
                } catch (e) { /* ignore */ }
            }
            return '';
        };

        let rawTitle = '';
        try { rawTitle = document.title || ''; } catch (e) { /* ignore */ }
        let title = rawTitle.replace(/(_|-)\s*哔哩哔哩.*/, '').trim();

        const mainTitle = pickText(['h1.video-title', '.media-info-title-t', '.video-title']);
        const activePart = pickText([
            '.video-pod__item.is-active .title',
            '.list-box li.on .part',
            '.ep-item.cursor'
        ]);

        if (mainTitle) {
            if (activePart && !mainTitle.includes(activePart)) {
                title = `${mainTitle}_${activePart}`;
            } else if (!activePart && ctx.stateTitle && ctx.stateTitle.length > mainTitle.length) {
                // 番剧/多 P 的选集标题通常比页面主标题更完整
                title = ctx.stateTitle;
            } else {
                title = mainTitle;
            }
        } else if (ctx.stateTitle) {
            title = ctx.stateTitle;
        }

        if (!title || title === 'bilibili' || title === '哔哩哔哩') {
            title = ctx.stateTitle || '未知视频';
        }

        let author = pickText(['.up-name', '.username', '.staff-name', '.up-info--name', '.upname']);
        if (!author) author = ctx.stateAuthor || '';

        return {
            title: title.trim(),
            author: author.trim(),
            url: location.href.split('#')[0]
        };
    }

    // ================================================================
    //  B 站：字幕获取
    // ================================================================
    function gmFetchText(url, timeout = 12000) {
        return new Promise((resolve, reject) => {
            try {
                GM_xmlhttpRequest({
                    method: 'GET',
                    url: url,
                    timeout: timeout,
                    onload: (response) => {
                        if (response.status >= 200 && response.status < 300) {
                            resolve(response.responseText || '');
                        } else {
                            reject(new Error(`HTTP ${response.status}`));
                        }
                    },
                    onerror: () => reject(new Error('网络请求失败')),
                    ontimeout: () => reject(new Error('网络请求超时'))
                });
            } catch (e) {
                reject(e);
            }
        });
    }

    async function gmFetchJson(url, timeout = 12000) {
        const text = await gmFetchText(url, timeout);
        return JSON.parse(String(text).replace(/^\uFEFF/, ''));
    }

    function isMusicOnlyText(text) {
        const trimmed = String(text || '').trim();
        if (!trimmed) return true;

        const lines = trimmed.split(/\n+/).map(line => line.trim()).filter(Boolean);
        if (!lines.length) return true;

        // “♪ 音乐 ♪”“[音效]”这类纯音乐/音效轨没有总结价值
        return lines.every(line =>
            /^[♪♫\s\[\]()（）]*(?:音乐|音效|music|sound)[♪♫\s\[\]()（）]*$/i.test(line)
        );
    }

    function transcriptScore(text) {
        const trimmed = String(text || '').trim();
        if (!trimmed || isMusicOnlyText(trimmed)) return 0;
        return trimmed.length;
    }

    function pickBestTranscript(candidates) {
        let best = '';
        let bestScore = 0;
        for (const text of candidates) {
            const score = transcriptScore(text);
            if (score > bestScore) {
                best = text;
                bestScore = score;
            }
        }
        return best;
    }

    function pickSubtitleCandidates(subtitles) {
        const list = Array.isArray(subtitles)
            ? subtitles.filter(item => item && item.subtitle_url)
            : [];
        if (!list.length) return [];

        const lanOf = item => String(item.lan || '').toLowerCase();
        const zh = list.filter(item => lanOf(item).includes('zh'));
        const en = list.filter(item => lanOf(item).startsWith('en'));
        const pool = zh.length ? zh : (en.length ? en : list);

        // 同一语言下可能同时有“正文”和“音乐”两条 AI 轨道，全部拉下来按内容选
        return pool.slice(0, 6);
    }

    async function resolveVideoIds(ctx, force = false) {
        if (!ctx || !ctx.bvid) return ctx;
        if (!force && ctx.aid && ctx.cid) return ctx;

        try {
            const view = await gmFetchJson(
                `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(ctx.bvid)}`,
                8000
            );
            const data = view && view.data;
            if (data) {
                ctx.aid = data.aid || ctx.aid || '';
                const p = parseInt(new URLSearchParams(location.search).get('p') || '1', 10) || 1;
                const pages = Array.isArray(data.pages) ? data.pages : [];
                const page = pages.find(item => Number(item.page) === p) || pages[0];
                ctx.cid = (page && page.cid) || data.cid || ctx.cid || '';
                if (!ctx.stateTitle) ctx.stateTitle = data.title || '';
                if (!ctx.stateAuthor) ctx.stateAuthor = (data.owner && data.owner.name) || '';
            }
        } catch (e) { /* 网络失败时保留原 ctx */ }
        return ctx;
    }

    async function tryGetSubtitleFromApi(ctx) {
        const apiUrls = [];

        // 番剧优先用 ep_id：切集后 URL 才是最新标识
        if (ctx.epId) {
            apiUrls.push(`https://api.bilibili.com/x/player/v2?ep_id=${encodeURIComponent(ctx.epId)}`);
            apiUrls.push(`https://api.bilibili.com/x/player/wbi/v2?ep_id=${encodeURIComponent(ctx.epId)}`);
        }

        // 播放器当前实际使用的字幕列表接口（需要登录态，返回 JSON 时可直接拿到 subtitle_url）
        if (ctx.aid) {
            const contextExt = encodeURIComponent(JSON.stringify({ video_type: 1 }));
            apiUrls.push(
                `https://api.bilibili.com/x/v2/subtitle/web/view?oid=${encodeURIComponent(ctx.aid)}` +
                `&pid=${encodeURIComponent(ctx.aid)}&context_ext=${contextExt}` +
                `&type=1&cur_production_type=0&preferred_language=ai-zh&playlist_switch=0`
            );
        }

        if (ctx.bvid) {
            // __INITIAL_STATE__ 偶尔拿不到 cid，用 view 接口补一下
            if (!ctx.cid) {
                try {
                    const view = await gmFetchJson(
                        `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(ctx.bvid)}`,
                        8000
                    );
                    const data = view && view.data;
                    if (data) {
                        ctx.aid = ctx.aid || data.aid || '';
                        const p = parseInt(new URLSearchParams(location.search).get('p') || '1', 10) || 1;
                        const pages = Array.isArray(data.pages) ? data.pages : [];
                        const page = pages.find(item => Number(item.page) === p) || pages[0];
                        ctx.cid = (page && page.cid) || data.cid || '';
                        if (!ctx.stateTitle) ctx.stateTitle = data.title || '';
                        if (!ctx.stateAuthor) ctx.stateAuthor = (data.owner && data.owner.name) || '';
                    }
                } catch (e) { /* ignore */ }
            }

            if (ctx.cid) {
                apiUrls.push(`https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(ctx.bvid)}&cid=${encodeURIComponent(ctx.cid)}`);
                apiUrls.push(`https://api.bilibili.com/x/player/wbi/v2?bvid=${encodeURIComponent(ctx.bvid)}&cid=${encodeURIComponent(ctx.cid)}`);
            }
        }

        let bestOverall = '';
        let bestOverallScore = 0;

        for (const apiUrl of apiUrls) {
            try {
                const json = await gmFetchJson(apiUrl, 8000);
                const subtitles = json && json.data && json.data.subtitle && json.data.subtitle.subtitles;
                if (!Array.isArray(subtitles) || !subtitles.length) continue;

                const candidates = pickSubtitleCandidates(subtitles);
                const contents = [];

                for (const track of candidates) {
                    if (!track.subtitle_url) continue;
                    if (!isSubtitleUrlForCurrentVideo(track.subtitle_url, ctx)) {
                        console.warn('[视频AI] 跳过非当前视频的字幕轨道:', track.subtitle_url.split('?')[0]);
                        continue;
                    }
                    // 先记下来：即使下载失败，错误提示和缓存重试也能用上
                    recordSubtitleUrl(track.subtitle_url);
                    try {
                        const content = await fetchSubtitleContent(track.subtitle_url);
                        if (content) contents.push(content);
                    } catch (e) { /* 试下一条轨道 */ }
                }

                const best = pickBestTranscript(contents);
                const score = transcriptScore(best);
                if (score > bestOverallScore) {
                    bestOverall = best;
                    bestOverallScore = score;
                }
                // 已经拿到像样的正文，就不必再试后面的接口
                if (score >= 200) return best;
            } catch (e) { /* 尝试下一个接口 */ }
        }

        return bestOverall;
    }

    async function fetchSubtitleContent(url) {
        let fullUrl = String(url || '');
        if (fullUrl.startsWith('//')) fullUrl = 'https:' + fullUrl;
        if (!/^https?:\/\//i.test(fullUrl)) return '';

        // 优先用页面自己的 fetch：播放器已经成功请求过这个地址，
        // 走页面上下文既带 Referer/Cookie，也不受 Tampermonkey @connect 限制。
        try {
            const pageFetch = (typeof unsafeWindow !== 'undefined' && typeof unsafeWindow.fetch === 'function')
                ? unsafeWindow.fetch.bind(unsafeWindow)
                : null;
            if (pageFetch) {
                const response = await pageFetch(fullUrl, { credentials: 'include' });
                if (response && response.ok) {
                    const text = await response.text();
                    const data = JSON.parse(String(text).replace(/^\uFEFF/, ''));
                    return jsonToTxt(data);
                }
            }
        } catch (e) { /* CORS / 权限问题，回退 GM_xmlhttpRequest */ }

        const text = await gmFetchText(fullUrl, 12000);
        const data = JSON.parse(String(text).replace(/^\uFEFF/, ''));
        return jsonToTxt(data);
    }

    function jsonToTxt(subtitleData) {
        let body = null;

        if (subtitleData && Array.isArray(subtitleData.body)) {
            body = subtitleData.body;
        } else if (subtitleData && subtitleData.data && Array.isArray(subtitleData.data.body)) {
            body = subtitleData.data.body;
        }

        if (!body) throw new Error('字幕数据格式异常');

        const lines = [];
        let last = '';
        body.forEach(item => {
            const line = String((item && item.content) || '').trim();
            if (!line || line === last) return;
            lines.push(line);
            last = line;
        });
        return lines.join('\n');
    }

    // 兜底：从已拦截的地址里抓；字幕列表响应可能比点击稍晚，做几次短暂重试
    async function getSubtitleFromCache(ctx, retries = 2) {
        for (let attempt = 0; attempt <= retries; attempt++) {
            const urls = getSubtitleUrls()
                .filter(url => isSubtitleUrlForCurrentVideo(url, ctx))
                .slice(0, 6);
            if (urls.length) {
                const contents = await Promise.all(urls.map(async url => {
                    try {
                        return await fetchSubtitleContent(url);
                    } catch (e) {
                        return '';
                    }
                }));
                const best = pickBestTranscript(contents);
                if (best) return best;
            }
            if (attempt < retries) await sleep(250);
        }
        return '';
    }

    // ================================================================
    //  B 站：主流程
    // ================================================================
    function buildPayload(meta, transcript) {
        const metaLines = [
            `【视频标题】：${meta.title || '未知视频'}`,
            `【视频链接】：${meta.url}`
        ];
        if (meta.author) metaLines.push(`【UP主】：${meta.author}`);

        return `${SUMMARY_PROMPT}\n\n${metaLines.join('\n')}\n\n--- 视频字幕 ---\n${transcript.trim()}`;
    }

    async function triggerSummary() {
        if (isRunning) return;
        isRunning = true;
        syncPageKey();
        setButtonState('loading');
        showInfoBar('正在抓取字幕，请稍候...', 'info', 0);

        try {
            const provider = getSelectedProvider();
            if (!provider) throw new Error('未选择 AI 模型');

            const ctx = getVideoContext();

            // 关键：先按当前 URL 的 bvid 解析出正确的 aid/cid，避免 SPA 切换后沿用上一支视频的 ID
            if (!ctx.epId) {
                await resolveVideoIds(ctx, true).catch(() => {});
            }

            // API 与拦截缓存同时尝试，优先用 API 的结果
            const apiTask = tryGetSubtitleFromApi(ctx).catch(() => '');
            const cacheTask = getSubtitleFromCache(ctx).catch(() => '');

            const apiText = await apiTask;
            const cacheText = apiText ? '' : await cacheTask;
            const transcript = apiText || cacheText;

            const candidateUrls = getSubtitleUrls();
            const matchingUrls = candidateUrls.filter(url => isSubtitleUrlForCurrentVideo(url, ctx));
            const excludedUrls = candidateUrls.filter(url => !isSubtitleUrlForCurrentVideo(url, ctx));
            console.info('[视频AI] 字幕候选:', matchingUrls.map(url => url.split('?')[0]),
                '| 排除非当前视频:', excludedUrls.map(url => url.split('?')[0]),
                '| API 长度:', apiText.length, '| 缓存长度:', cacheText.length);

            if (!transcript || !transcript.trim()) {
                if (matchingUrls.length > 0) {
                    throw new Error(`找到了 ${matchingUrls.length} 条当前视频的字幕地址，但下载失败（可能已过期）：请重新切换一次字幕再试`);
                }
                if (excludedUrls.length > 0) {
                    throw new Error('只找到了其他视频的字幕地址，已自动排除。请在播放器里重新切换一次当前视频的字幕再试');
                }
                throw new Error('未抓取到字幕：请先在播放器底部打开/切换一次字幕，再点总结');
            }

            const trimmedTranscript = transcript.trim();
            if (transcriptScore(trimmedTranscript) === 0) {
                throw new Error('抓到的字幕只有音乐/音效标记，请在播放器底部切换一次“中文”字幕再试');
            }
            if (trimmedTranscript.length < 20) {
                console.info('[视频AI] 字幕较短（' + trimmedTranscript.length + ' 字），仍继续发送');
            }

            const meta = getMediaMetadata(ctx);
            const payload = buildPayload(meta, trimmedTranscript);

            // 1. 存入油猴存储，带上时间戳和模型 id，供新标签页一次性消费
            GM_setValue(TASK_KEYS.bilibili, {
                content: payload,
                timestamp: Date.now(),
                provider: provider.id,
                source: 'bilibili'
            });

            // 2. 剪贴板备份，自动填充失败时还能手动粘贴
            try {
                if (typeof GM_setClipboard === 'function') GM_setClipboard(payload, 'text');
            } catch (e) { /* ignore */ }

            // 3. 给存储一点点同步时间，然后打开新标签页（当前页面保持不变）
            await sleep(120);
            openProviderTab(provider);

            showInfoBar('已打开 ' + provider.name + ' 新标签页，正在自动填入并发送...', 'success', 4000);
            setButtonState('done');
            setTimeout(() => setButtonState('idle'), 2500);
        } catch (err) {
            showInfoBar((err && err.message) ? err.message : String(err), 'error', 6000);
            setButtonState('idle');
        } finally {
            isRunning = false;
        }
    }

    // ================================================================
    //  B 站：界面
    // ================================================================
    function addGlobalStyles() {
        if (document.getElementById('bili-ai-summary-style')) return;
        const style = document.createElement('style');
        style.id = 'bili-ai-summary-style';
        style.textContent = `
            .bilibili-ai-summary-infobar {
                position: fixed;
                top: 50%;
                left: 50%;
                transform: translate(-50%, -50%);
                max-width: 80vw;
                background-color: rgba(25, 26, 27, 0.98);
                border-radius: 8px;
                padding: 12px 18px;
                color: #fff;
                font-size: 14px;
                line-height: 1.5;
                z-index: 2147483647;
                box-shadow: 0 10px 40px rgba(0, 0, 0, 0.8);
                transition: all 0.3s ease;
                pointer-events: none;
            }
            .bilibili-ai-summary-infobar.info { border-left: 4px solid #00a1d6; }
            .bilibili-ai-summary-infobar.success { border-left: 4px solid #52c41a; }
            .bilibili-ai-summary-infobar.error { border-left: 4px solid #f5222d; }

            .bpx-player-ai-summary-wrap {
                position: absolute;
                top: 16px;
                right: 20px;
                z-index: 80;
                display: flex;
                align-items: center;
                gap: 6px;
            }
            .bpx-player-ai-summary-btn {
                background: rgba(0, 0, 0, 0.65);
                color: #ffffff;
                border: 1px solid rgba(255, 255, 255, 0.3);
                padding: 6px 14px;
                border-radius: 20px;
                font-size: 13px;
                font-weight: 500;
                cursor: pointer;
                display: flex;
                align-items: center;
                gap: 5px;
                backdrop-filter: blur(8px);
                transition: all 0.25s ease;
                user-select: none;
            }
            .bpx-player-ai-summary-btn:hover {
                background: rgba(0, 161, 214, 0.85);
                border-color: #00a1d6;
                transform: scale(1.05);
                box-shadow: 0 4px 15px rgba(0, 161, 214, 0.4);
            }
            .bpx-player-ai-summary-btn:disabled {
                cursor: not-allowed;
                opacity: 0.75;
                transform: none;
                box-shadow: none;
            }

            .video-ai-summary-select {
                background: rgba(0, 0, 0, 0.65);
                color: #fff;
                border: 1px solid rgba(255, 255, 255, 0.3);
                border-radius: 16px;
                padding: 5px 8px;
                font-size: 12px;
                line-height: 1.4;
                cursor: pointer;
                outline: none;
                max-width: 110px;
                backdrop-filter: blur(8px);
            }
            .video-ai-summary-select:hover { border-color: #00a1d6; }
            .video-ai-summary-select option { color: #000; background: #fff; }
            #yt-ai-summary-select { max-width: 150px; }

            #yt-ai-summary-wrap {
                position: absolute;
                top: 20px;
                right: 20px;
                z-index: 6000;
                display: flex;
                align-items: center;
                gap: 8px;
            }
            #yt-ai-summary-btn {
                padding: 8px 14px;
                background: linear-gradient(135deg, rgba(102,126,234,0.9) 0%, rgba(118,75,162,0.9) 100%);
                color: #fff;
                border: none;
                border-radius: 20px;
                font-size: 13px;
                font-weight: 600;
                cursor: pointer;
                box-shadow: 0 4px 12px rgba(0,0,0,0.3);
                transition: transform 0.2s, background 0.2s;
                backdrop-filter: blur(4px);
            }
            #yt-ai-summary-btn:hover {
                transform: scale(1.05);
                background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            }
            #yt-ai-summary-btn:disabled {
                background: #999;
                cursor: not-allowed;
                transform: none;
            }

            #yt-ai-card-summary-btn {
                position: fixed;
                display: none;
                padding: 6px 13px;
                background: rgba(0, 0, 0, 0.85);
                color: #fff;
                border: 1px solid rgba(255, 255, 255, 0.35);
                border-radius: 20px;
                font-size: 13px;
                font-weight: 600;
                font-family: Roboto, Arial, sans-serif;
                line-height: 1.4;
                cursor: pointer;
                z-index: 2147483647;
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
                transition: background 0.2s, transform 0.2s;
                user-select: none;
            }
            #yt-ai-card-summary-btn:hover {
                background: #c4302b;
                transform: scale(1.05);
            }
            #yt-ai-card-summary-btn:disabled {
                background: #2e7d32;
                cursor: default;
                transform: none;
            }
        `;
        (document.head || document.documentElement).appendChild(style);
    }

    function showInfoBar(message, type = 'info', duration = 3000) {
        const existing = document.querySelector('.bilibili-ai-summary-infobar');
        if (existing) existing.remove();

        const infoBar = document.createElement('div');
        infoBar.className = `bilibili-ai-summary-infobar ${type}`;
        infoBar.textContent = message;
        (document.body || document.documentElement).appendChild(infoBar);

        if (duration > 0) {
            setTimeout(() => {
                if (infoBar.parentNode) infoBar.remove();
            }, duration);
        }
    }

    function setButtonState(state) {
        if (!summaryButton) return;

        if (state === 'loading') {
            summaryButton.disabled = true;
            summaryButton.textContent = '⏳ 抓取字幕...';
        } else if (state === 'done') {
            summaryButton.disabled = true;
            summaryButton.textContent = '✅ 已打开新标签页';
        } else {
            summaryButton.disabled = false;
            summaryButton.textContent = '✨ AI 总结';
        }
    }

    function mountButton() {
        const container = document.querySelector('#bilibili-player') ||
            document.querySelector('.bpx-player-container') ||
            document.querySelector('.bilibili-player-area');

        if (!container) return;

        if (!summaryWrap) {
            summaryWrap = document.createElement('div');
            summaryWrap.className = 'bpx-player-ai-summary-wrap';

            summaryButton = document.createElement('button');
            summaryButton.type = 'button';
            summaryButton.className = 'bpx-player-ai-summary-btn';
            summaryButton.textContent = '✨ AI 总结';
            summaryButton.title = '抓取字幕，并在新标签页打开所选 AI 总结';
            summaryButton.addEventListener('click', (event) => {
                event.stopPropagation();
                event.preventDefault();
                triggerSummary();
            });

            providerSelect = createProviderSelect(getSelectedProvider().id, (id) => {
                setSelectedProvider(id);
                console.info('[视频AI] 已切换模型:', getSelectedProvider().name);
            });

            summaryWrap.appendChild(summaryButton);
            summaryWrap.appendChild(providerSelect);
        }

        // 其他标签页改了模型时，顺手同步下拉框（用户正在操作时不打断）
        if (providerSelect && document.activeElement !== providerSelect) {
            const selectedId = getSelectedProvider().id;
            if (providerSelect.value !== selectedId) providerSelect.value = selectedId;
        }

        if (!container.contains(summaryWrap)) {
            container.appendChild(summaryWrap);
        }

        // 清理旧单模型脚本可能残留的按钮，避免同时出现两个
        container.querySelectorAll('.bpx-player-ai-summary-btn').forEach(btn => {
            if (!summaryWrap.contains(btn)) btn.remove();
        });
    }

    // 页面地址变化时清空上一支视频/上一集的字幕缓存
    function syncPageKey() {
        const key = location.pathname + location.search;
        if (key === lastPageKey) return false;
        lastPageKey = key;
        pageKeyStartedAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
        interceptedSubtitleUrls = [];
        return true;
    }

    function runBilibili() {
        addGlobalStyles();

        lastPageKey = location.pathname + location.search;
        // 首次加载不过滤 performance 记录；SPA 切页时才记录切换时间
        pageKeyStartedAt = 0;
        setInterval(() => {
            if (syncPageKey()) setButtonState('idle');
        }, 800);

        mountButton();
        setInterval(mountButton, 1000);
    }

    // ================================================================
    //  YouTube：界面 + 字幕抓取
    // ================================================================
    let ytWrap = null;
    let ytButton = null;
    let ytTargetSelect = null;
    let ytRunning = false;

    // 列表悬浮按钮状态提前声明：runYouTube 初始化时 syncYouTubeTargetLabels 会访问它们
    let ytCardButton = null;
    let ytActiveCard = null;
    let ytActiveVideoUrl = '';
    let ytCardBusy = false;

    function runYouTube() {
        // 修复 YouTube Trusted Types
        if (window.trustedTypes && window.trustedTypes.createPolicy) {
            try {
                window.trustedTypes.createPolicy('default', {
                    createHTML: (value) => value,
                    createScriptURL: (value) => value,
                    createScript: (value) => value
                });
            } catch (e) { /* 已存在则忽略 */ }
        }

        addGlobalStyles();

        function createWrap() {
            ytWrap = document.createElement('div');
            ytWrap.id = 'yt-ai-summary-wrap';

            ytButton = document.createElement('button');
            ytButton.id = 'yt-ai-summary-btn';
            ytButton.type = 'button';
            ytButton.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                onYouTubeClick(location.href.split('#')[0]);
            });

            // 总结目标下拉：播放页切换一次，GM 持久化，列表悬浮按钮跟着变
            ytTargetSelect = createProviderSelect(getSelectedYTTarget().id, (id) => {
                setSelectedYTTarget(id);
                syncYouTubeTargetLabels();
                console.info('[视频AI] 已切换总结目标:', getSelectedYTTarget().name);
            }, YT_TARGETS);
            ytTargetSelect.id = 'yt-ai-summary-select';

            ytWrap.appendChild(ytButton);
            ytWrap.appendChild(ytTargetSelect);
            syncYouTubeTargetLabels();
        }

        async function onYouTubeClick(videoUrl) {
            if (ytRunning) return;
            ytRunning = true;
            setYouTubeButtonState('loading');

            try {
                // 播放页按钮作用于当前正在播放的视频，列表卡片按钮传卡片自己的链接
                await sendYouTubeSummary(videoUrl || location.href.split('#')[0]);

                setYouTubeButtonState('done');
                setTimeout(() => setYouTubeButtonState('idle'), 2500);
            } catch (err) {
                showInfoBar('打开失败：' + ((err && err.message) ? err.message : String(err)), 'error', 5000);
                setYouTubeButtonState('idle');
            } finally {
                ytRunning = false;
            }
        }

        function setYouTubeButtonState(state) {
            if (!ytButton) return;
            const ui = getYTTargetUi();
            if (state === 'loading') {
                ytButton.disabled = true;
                ytButton.textContent = ui.loading;
            } else if (state === 'done') {
                ytButton.disabled = true;
                ytButton.textContent = ui.done;
            } else {
                ytButton.disabled = false;
                ytButton.textContent = ui.label;
            }
        }

        function mountYouTubeButton() {
            // 播放器内按钮只属于 /watch 页；首页 / 搜索 / 频道等由悬浮卡片按钮负责
            if (location.pathname !== '/watch') return;

            const player = document.getElementById('movie_player');
            if (!player) {
                if (ytWrap && ytWrap.parentNode) ytWrap.remove();
                return;
            }

            if (!ytWrap) createWrap();

            if (!player.contains(ytWrap)) player.appendChild(ytWrap);

            // 其他标签页改了总结目标时，顺手同步下拉框和按钮文案（用户正在操作时不打断）
            if (ytTargetSelect && document.activeElement !== ytTargetSelect) {
                const selectedId = getSelectedYTTarget().id;
                if (ytTargetSelect.value !== selectedId) {
                    ytTargetSelect.value = selectedId;
                    syncYouTubeTargetLabels();
                }
            }

            // 清理旧脚本/旧版本可能残留的内容，避免重复按钮或残留的下拉框
            document.querySelectorAll('#yt-ai-summary-btn, #yt-ai-summary-select').forEach(el => {
                if (!ytWrap.contains(el)) el.remove();
            });
        }

        mountYouTubeButton();
        document.addEventListener('yt-navigate-finish', mountYouTubeButton);
        setInterval(mountYouTubeButton, 2000);

        // 首页 / 相关视频列表 / 播放列表：hover 卡片即出现 AI 总结按钮
        initYouTubeCardButtons();
    }

    // ================================================================
    //  YouTube：首页 / 相关视频列表的悬浮按钮
    //  参考 youtube-summary-collector/content.js：全局单例悬浮按钮 + 事件委托，
    //  不往每张卡片注入 DOM，天然兼容 SPA 导航和无限滚动
    // ================================================================
    const YT_CARD_SELECTORS = [
        'ytd-rich-grid-media',                  // 首页大卡片
        'ytd-video-renderer',                   // 搜索 / 订阅列表
        'ytd-compact-video-renderer',           // 播放页右侧「接下来播放」相关视频
        'ytd-grid-video-renderer',              // 频道网格
        'ytd-rich-item-renderer',               // 新版首页 ViewModel DOM
        'yt-lockup-view-model',                 // 新版右侧推荐列表 DOM
        'ytd-playlist-video-renderer',          // 播放列表页
        'ytd-playlist-panel-video-renderer'     // 播放页队列面板
    ].join(', ');

    const YT_THUMB_SELECTORS = [
        'ytd-thumbnail',
        'a#thumbnail',
        '.ytLockupViewModelContentImage',
        'yt-image'
    ].join(', ');

    // 按钮状态变量已在 YouTube 区块顶部统一声明

    // 三个目标共用的文案表，避免各处重复散落的字符串判断
    function getYTTargetUi() {
        const id = getSelectedYTTarget().id;
        if (id === 'ai-studio') {
            return {
                label: '✨ Studio 总结',
                hint: '预填到 Google AI Studio：需手动开启 Grounding 并点 Run',
                loading: '⏳ 预填到 Studio...',
                done: '✅ 已预填，请点 Run'
            };
        }
        if (id === 'gem') {
            return {
                label: '✨ Skill 总结',
                hint: '调用 Gemini 技能「' + GEM_SKILL_NAME + '」：@ 唤起技能后附上视频链接',
                loading: '⏳ 唤起 Skill...',
                done: '✅ 已发送到 Skill'
            };
        }
        return {
            label: '✨ AI 总结',
            hint: '在 Google AI 模式里总结这个视频（按链接）',
            loading: '⏳ 打开 AI 模式...',
            done: '✅ 已打开新标签页'
        };
    }

    // 目标切换 / 状态复位时，把播放页按钮和列表悬浮按钮的文案一起同步
    function syncYouTubeTargetLabels() {
        const ui = getYTTargetUi();

        // 点击进行中不要覆盖「已打开 / 失败」这类临时状态
        if (ytButton && !ytRunning) {
            ytButton.textContent = ui.label;
            ytButton.title = ui.hint;
        }
        if (ytCardButton && !ytCardBusy) {
            ytCardButton.textContent = ui.label;
            ytCardButton.title = ui.hint;
        }
    }

    // 只要干净的 watch 链接：去掉 list / t / index / si 等参数
    function cleanYouTubeVideoUrl(raw) {
        if (!raw) return '';
        try {
            const url = new URL(raw, location.origin);
            if (!/(^|\.)youtube\.com$/.test(url.hostname)) return '';
            // 本次不处理 Shorts / 频道 / 播放列表等非普通视频卡片
            if (url.pathname !== '/watch') return '';
            const v = url.searchParams.get('v');
            if (!v) return '';
            return 'https://www.youtube.com/watch?v=' + encodeURIComponent(v);
        } catch (e) {
            return '';
        }
    }

    function extractVideoUrlFromCard(card) {
        const anchors = [];
        const push = (node) => {
            if (node && anchors.indexOf(node) === -1) anchors.push(node);
        };

        try {
            push(card.querySelector('a#thumbnail'));
            push(card.querySelector('a[href*="/watch?"]'));
            push(card.querySelector('a.ytLockupViewModelContentImage'));
            card.querySelectorAll('a[href]').forEach(push);
        } catch (e) { /* ignore */ }

        for (const anchor of anchors) {
            const clean = cleanYouTubeVideoUrl(anchor.getAttribute('href') || anchor.href || '');
            if (clean) return clean;
        }
        return '';
    }

    function initYouTubeCardButtons() {
        // 脚本热更新 / 多实例残留的僵尸按钮，只保留一个
        document.querySelectorAll('[data-video-ai-card-btn]').forEach(node => {
            if (node !== ytCardButton) node.remove();
        });

        ytCardButton = document.createElement('button');
        ytCardButton.id = 'yt-ai-card-summary-btn';
        ytCardButton.type = 'button';
        ytCardButton.dataset.videoAiCardBtn = '1';
        (document.body || document.documentElement).appendChild(ytCardButton);
        syncYouTubeTargetLabels();

        ytCardButton.addEventListener('click', onYouTubeCardButtonClick);
        document.addEventListener('mouseover', onYouTubeCardMouseOver);
        document.addEventListener('scroll', () => hideYouTubeCardButton(true), { capture: true, passive: true });
        document.addEventListener('yt-navigate-finish', () => hideYouTubeCardButton(true));
    }

    function onYouTubeCardMouseOver(event) {
        if (!ytCardButton) return;
        const target = event.target;
        if (!target || target === ytCardButton || ytCardButton.contains(target)) return;

        // 鼠标移进脱离文档流的悬浮预览播放器时，保持按钮显示
        if (target.closest && !target.closest(YT_CARD_SELECTORS) &&
            target.closest('ytd-video-preview, ytd-inline-preview, #inline-preview-player')) {
            return;
        }

        const card = target.closest ? target.closest(YT_CARD_SELECTORS) : null;
        if (!card) {
            hideYouTubeCardButton(true);
            return;
        }

        if (card !== ytActiveCard) {
            ytActiveCard = card;
            ytActiveVideoUrl = extractVideoUrlFromCard(card);
        }

        // 频道 / Shorts / 播放列表等拿不到普通视频链接，不显示按钮
        if (!ytActiveVideoUrl || !document.contains(card)) {
            hideYouTubeCardButton(false);
            return;
        }

        const anchor = card.querySelector(YT_THUMB_SELECTORS);
        const thumbRect = anchor && anchor.getBoundingClientRect
            ? anchor.getBoundingClientRect()
            : null;

        let rightEdge;
        let topEdge;
        if (thumbRect && thumbRect.width && thumbRect.height) {
            rightEdge = thumbRect.right;
            topEdge = thumbRect.top;
        } else {
            // YouTube hover 预览会隐藏原缩略图（宽高归零），降级用整张卡片定位
            const cardRect = card.getBoundingClientRect();
            if (!cardRect || !cardRect.width || !cardRect.height) {
                hideYouTubeCardButton(false);
                return;
            }
            // 横向列表卡片右边是标题区，用常见缩略图宽度把右边缘拉回缩略图一侧
            const isSideBySide = card.matches(
                'ytd-compact-video-renderer, ytd-playlist-panel-video-renderer, ytd-playlist-video-renderer'
            );
            rightEdge = isSideBySide
                ? Math.min(cardRect.right, cardRect.left + 168)
                : cardRect.right;
            topEdge = cardRect.top;
        }

        // 先让按钮可见才能量到真实宽度；同帧内隐藏再恢复，不会闪烁
        ytCardButton.style.visibility = 'hidden';
        ytCardButton.style.display = 'block';
        const btnWidth = ytCardButton.offsetWidth || 96;

        // 右上角。右边缘留 44px 给 YouTube 自带的「稍后观看 / 加入队列」按钮，
        // 想更贴边把这个数字改小即可（8 = 几乎贴着右上角）
        const rightInset = 44;
        ytCardButton.style.left = (rightEdge - btnWidth - rightInset) + 'px';
        ytCardButton.style.top = (topEdge + 8) + 'px';
        ytCardButton.style.visibility = '';
    }

    function hideYouTubeCardButton(clearActive) {
        if (ytCardButton) ytCardButton.style.display = 'none';
        if (clearActive) {
            ytActiveCard = null;
            ytActiveVideoUrl = '';
        }
    }

    async function onYouTubeCardButtonClick(event) {
        event.preventDefault();
        event.stopPropagation();
        if (ytCardBusy || !ytActiveVideoUrl) return;

        // SPA 换页后旧卡片可能已被移除，避免总结到上一个视频
        if (!ytActiveCard || !document.contains(ytActiveCard)) {
            showInfoBar('视频卡片已失效，请把鼠标移到视频上再试', 'error', 3000);
            return;
        }

        ytCardBusy = true;
        ytCardButton.disabled = true;
        ytCardButton.textContent = getYTTargetUi().loading;

        try {
            await sendYouTubeSummary(ytActiveVideoUrl);
            ytCardButton.textContent = getYTTargetUi().done;
            setTimeout(resetYouTubeCardButton, 2500);
        } catch (err) {
            showInfoBar('打开失败：' + ((err && err.message) ? err.message : String(err)), 'error', 5000);
            resetYouTubeCardButton();
        } finally {
            ytCardBusy = false;
        }
    }

    function resetYouTubeCardButton() {
        if (!ytCardButton) return;
        ytCardButton.disabled = false;
        ytCardBusy = false; // 失败分支里 finally 还没跑，先复位才能让 sync 生效
        syncYouTubeTargetLabels();
    }

    // ================================================================
    //  Gemini Skill（消费者版 Gemini 原生不认 ?prompt=，只能由脚本注入）
    //  Skill 的调用方式是「@ 唤起 → 选中技能 → 附上视频链接」，
    //  所以不能一次性 insertText 了事：必须真的敲出 @，等技能列表弹出来，
    //  再点中同名条目生成技能 chip，最后才把链接发出去。
    //  注意：任务「只读不删」，确认发出去之后才消费，这样页面中途刷新还能重跑一次。
    // ================================================================
    function runGeminiGem() {
        if (gemTaskRunning) return;

        // 手动打开 Gemini（没有本脚本认领标记）时什么都不做，不打扰正常使用
        if (!GEM_TASK_TOKEN) {
            console.info('[视频AI] 本页没有认领标记，跳过（手动打开 Gemini 属正常）');
            return;
        }

        const task = peekGemTask(GEM_TASK_TOKEN);
        if (!task) {
            console.warn('[视频AI] 没找到对应任务（可能已发送过或已过期）:', GEM_TASK_TOKEN);
            return;
        }

        gemTaskRunning = true;
        console.info('[视频AI] Gemini Skill 启动:', task.videoUrl || GEM_TASK_TOKEN);

        runGeminiSkillTask(task).then(ok => {
            if (ok) {
                confirmGemTaskDone(GEM_TASK_TOKEN);
                console.info('[视频AI] 已发送，任务标记已消费');
            }
        }).catch(err => {
            console.warn('[视频AI] Skill 注入失败:', err);
            showGeminiFallbackToast();
        });
    }

    // composer 是否还活着：既要在文档里，又要有真实尺寸。
    // 真机踩坑：Gemini 从首页切到会话视图会重建 composer，旧节点变成 0x0 却仍能写入，
    // 于是脚本把字都敲进了一个不显示的幽灵元素，真正那个框一直是空的。
    function isLiveComposer(node) {
        if (!node) return false;
        try {
            if (!document.contains(node) && document.body && !document.body.contains(node)) return false;
        } catch (e) { /* ignore */ }
        try {
            const rect = node.getBoundingClientRect();
            if (rect.width < 40 || rect.height < 8) return false;
        } catch (e) { return false; }
        if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return false;
        return true;
    }

    async function ensureLiveComposer(current, timeout) {
        const limit = timeout || 6000;
        const startedAt = Date.now();

        while (Date.now() - startedAt < limit) {
            if (isLiveComposer(current)) return current;
            const next = findGeminiComposer([current]);
            if (isLiveComposer(next)) {
                console.info('[视频AI] 输入框被替换，已重新获取:', describeNode(next));
                return next;
            }
            await sleep(300);
        }

        if (isLiveComposer(current)) return current;
        console.warn('[视频AI] 输入框一直不可用:', describeNode(current));
        return null;
    }

    // 清空输入框。Gemini 会把首页草稿存下来，上一次没发出去的内容（甚至上次的
    // chip、链接、敲了一半的技能名）会在新标签里原样出现；不清掉的话脚本会
    // 把这次的 @ 接在旧内容后面，@ 不在行首/词首，Skills 面板根本不弹，
    // 然后又盲敲一遍技能名，越积越多。
    function clearComposer(editor) {
        if (!editor) return false;
        if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
            try {
                const proto = editor.tagName === 'TEXTAREA'
                    ? window.HTMLTextAreaElement.prototype
                    : window.HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                if (setter) setter.call(editor, ''); else editor.value = '';
                editor.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward', data: '' }));
            } catch (e) { /* ignore */ }
            return !composerText(editor).trim();
        }

        if (!composerText(editor).trim()) return true;

        // 首选：覆盖全选后删除（Range 方式，不依赖全页 selectAll）
        try {
            editor.focus();
            const range = document.createRange();
            range.selectNodeContents(editor);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            document.execCommand('delete');
        } catch (e) { /* ignore */ }

        if (!composerText(editor).trim()) return true;

        // 兜底：焦点在编辑器内时 selectAll + delete
        try {
            editor.focus();
            document.execCommand('selectAll');
            document.execCommand('delete');
        } catch (e) { /* ignore */ }

        return !composerText(editor).trim();
    }

    // 主流程：清空输入框 → @ → 等技能面板 → 点选 → 换行 + 链接 → 发送
    // Gemini 首页切到会话视图会把 composer 整个重建，所以每一步写入前都要
    // 确认手里的节点还活着（isLiveComposer），死了就重新抓一个。
    async function runGeminiSkillTask(task) {
        const videoUrl = task.videoUrl || String(task.prompt || '').split('\n').pop() || '';

        let input = await waitForGeminiComposer(20000);
        if (!input) {
            console.warn('[视频AI] 没找到 Gemini 输入框');
            dumpMentionDiagnostics(null);
            showGeminiFallbackToast();
            return false;
        }
        console.info('[视频AI] 输入框已就绪');

        input = await ensureLiveComposer(input);
        if (!input) {
            showGeminiFallbackToast();
            return false;
        }

        // 0. 清空残留：Gemini 草稿会把上次没发出去的内容原样带回新标签，
        //    不清掉就会越叠越多，且 @ 不在开头不弹 Skills 面板。
        const leftover = composerText(input).trim();
        if (leftover) {
            console.info('[视频AI] 输入框里有残留内容，先清空:', JSON.stringify(leftover.slice(0, 120)));
            const cleared = clearComposer(input);
            if (!cleared) {
                console.warn('[视频AI] 输入框清不干净，停止自动填充');
                dumpMentionDiagnostics(input);
                showGeminiFallbackToast('输入框里有上次没发出去的内容，请手动清空后再试');
                return false;
            }
            placeCaretAtEnd(input);
            await sleep(250);
        }

        placeCaretAtEnd(input);
        await sleep(250);

        // 1. 敲一个 @，触发技能列表
        typeEditableChar(input, '@');
        await sleep(800);

        // 打字过程里 composer 可能被换掉，换掉后新节点是空的，得重敲
        input = await ensureLiveComposer(input);
        if (!input) {
            showGeminiFallbackToast();
            return false;
        }

        if (!composerText(input).includes('@')) {
            console.info('[视频AI] 输入框被重置，重新敲 @');
            typeEditableChar(input, '@');
            await sleep(600);
        }

        // 有的富文本编辑器不吃 execCommand，写不进去就退化成 paste
        if (!composerText(input).includes('@')) {
            console.warn('[视频AI] execCommand 写入无效，改试 paste');
            pasteIntoComposer(input, '@');
            await sleep(600);
        }
        if (!composerText(input).includes('@')) {
            console.warn('[视频AI] 输入框完全拒绝写入');
            showGeminiFallbackToast('输入框拒绝脚本写入：内容已复制，请按 ⌘V 粘贴后从 @ 列表选「' + GEM_SKILL_NAME + '」');
            return false;
        }

        // 敲完 @ 之后输入框里应当只有这一个 @，否则说明还有残留，
        // 后续点选/发送都会带上脏内容，直接停手。
        const afterAt = composerText(input).trim();
        if (afterAt !== '@') {
            console.warn('[视频AI] 敲完 @ 后输入框内容异常，停止自动填充:', JSON.stringify(afterAt.slice(0, 120)));
            dumpMentionDiagnostics(input);
            showGeminiFallbackToast('输入框里有残留内容，请手动清空 Gemini 输入框后再试');
            return false;
        }

        // 2. 只敲了 @ 就先等面板（真机敲 @ 就弹 Skills 列表），点中即止
        let option = await waitForSkillMentionOption(GEM_SKILL_NAME, 2500);

        // 3. 没弹出来再逐字符敲名字（边敲边比对，命中就停）
        let typedCount = 1; // 已经有 1 个 @
        if (!option) {
            for (const char of Array.from(GEM_SKILL_NAME)) {
                input = await ensureLiveComposer(input);
                if (!input) break;
                typeEditableChar(input, char);
                typedCount++;
                await sleep(140);
                option = findSkillMentionOption(GEM_SKILL_NAME);
                if (option) break;
            }
        }

        // 4. 还没命中就再等一会儿，覆盖网络/列表延迟
        if (!option) option = await waitForSkillMentionOption(GEM_SKILL_NAME, 3000);

        // 5. 没选中技能就不要盲发：纯文本 @名字 发出去只会得到普通回答，
        //    把内容留在输入框里，提示用户手点一下 @ 列表更靠谱。
        if (!option) {
            console.warn('[视频AI] 未等到技能列表，已停止自动发送');
            dumpMentionDiagnostics(input);
            showGeminiFallbackToast('没等到技能列表：内容已填好，请手动在 @ 列表选中「' + GEM_SKILL_NAME + '」后再发送');
            return false;
        }
        console.info('[视频AI] 已找到技能条目，准备点选');

        await selectSkillMentionOption(input, option);

        input = await ensureLiveComposer(input);
        if (!input) {
            showGeminiFallbackToast();
            return false;
        }
        placeCaretAtEnd(input);
        await sleep(250);

        // 6. 点选之后清掉残留的纯文本「@油」之类（真页面里 chip 插进来了，
        //    但脚本敲进去的字不在框架的文本模型里，可能留在原地）
        const cleanOk = removeStrayMentionText(input, typedCount + 2);
        if (!cleanOk || composerText(input).indexOf(GEM_SKILL_NAME) === -1) {
            console.warn('[视频AI] 技能 chip 没稳住，停止发送');
            dumpMentionDiagnostics(input);
            showGeminiFallbackToast('没能选中技能：内容已填好，请手动点 @ 列表里的「' + GEM_SKILL_NAME + '」');
            return false;
        }

        // 7. 换行 + 视频链接
        insertEditableLineBreak(input);
        await sleep(150);
        insertEditableText(input, videoUrl);
        await sleep(250);

        // 链接没写进去（部分编辑器会丢第二次输入）就补一次 paste
        if (!composerHasVideo(input, videoUrl)) {
            console.warn('[视频AI] 链接没写进去，改试 paste');
            pasteIntoComposer(input, videoUrl);
            await sleep(400);
        }

        // 8. 硬性拦截：没有链接就绝不发送，否则会发出一条空的技能请求；
        //    同时校验「只有一个链接、一个技能名」，防止旧残留混进来
        const finalText = composerText(input);
        const linkCount = (finalText.match(/youtube\.com\/watch\?v=/g) || []).length;
        const skillCount = finalText.split(GEM_SKILL_NAME).length - 1;
        if (!composerHasVideo(input, videoUrl) || linkCount !== 1 || skillCount !== 1) {
            console.warn('[视频AI] 输入框内容不干净，停止发送:', JSON.stringify(finalText.slice(0, 160)));
            dumpMentionDiagnostics(input);
            showGeminiFallbackToast('输入框里有重复内容，已停止发送，请手动清空后重试');
            return false;
        }

        // 9. 点发送（绝不用回车，回车会直接发消息），再确认输入框被清空
        const clicked = await clickGeminiSend(input);
        if (!clicked) {
            showGeminiFallbackToast('没找到发送按钮：内容已填好，请手动点发送');
            return false;
        }

        await sleep(1500);
        if (composerText(input).trim()) {
            console.warn('[视频AI] 发送后输入框仍有内容，可能没发出去');
            showGeminiFallbackToast('消息似乎没发出去，输入框里还有内容，请手动点发送');
            return false;
        }
        return true;
    }

    // 输入框可能还没挂载、也可能在页面加载过程中被整体替换，
    // 所以要求「连续两次拿到同一个元素」并且「真的能聚焦」才算数。
    // 不能聚焦的元素基本可以判定选错了（隐藏/离屏/只读的编辑器），直接换下一个候选。
    async function waitForGeminiComposer(timeout) {
        const startedAt = Date.now();
        const rejected = [];
        let last = null;

        while (Date.now() - startedAt < timeout) {
            const candidate = findGeminiComposer(rejected);
            if (candidate) {
                if (candidate === last) {
                    try { candidate.focus(); } catch (e) { /* ignore */ }
                    const active = document.activeElement;
                    const focused = active === candidate || (active && candidate.contains && candidate.contains(active));

                    if (focused || !active) {
                        console.info('[视频AI] 输入框确认:', describeNode(candidate), '聚焦=' + focused);
                        return candidate;
                    }

                    console.warn('[视频AI] 元素无法聚焦，换下一个:', describeNode(candidate));
                    rejected.push(candidate);
                    last = null;
                    continue;
                }
                last = candidate;
            }
            await sleep(500);
        }

        const fallback = findGeminiComposer(rejected);
        if (fallback) console.warn('[视频AI] 输入框未确认，兜底使用:', describeNode(fallback));
        return fallback;
    }

    // 定位输入框。最可靠的锚点是「发送按钮」：
    // 从发送按钮往上爬，第一个包含可编辑区的祖先，里面那个就是真正的聊天输入框。
    // 纯按坐标/属性打分容易认成侧栏搜索框或隐藏的编辑器（字写进去了但界面空白）。
    function findGeminiComposer(rejected) {
        const skip = rejected || [];

        const anchored = composerNearSendButton();
        // 锚点拿到的可能是被替换下来的幽灵节点（尺寸 0），必须再验一次
        if (anchored && isLiveComposer(anchored) && skip.indexOf(anchored) === -1) return anchored;

        const nodes = [];
        ['div[contenteditable="true"]', '[contenteditable="true"]', 'textarea'].forEach(selector => {
            try {
                document.querySelectorAll(selector).forEach(node => {
                    if (nodes.indexOf(node) === -1) nodes.push(node);
                });
            } catch (e) { /* ignore */ }
        });

        let best = null;
        let bestScore = -1;

        nodes.forEach(node => {
            if (skip.indexOf(node) !== -1) return;
            if (!isElementVisible(node)) return;

            let score = 0;
            const label = (
                (node.getAttribute('aria-label') || '') + ' ' +
                (node.getAttribute('placeholder') || '')
            ).toLowerCase();

            if ((node.getAttribute('role') || '') === 'textbox') score += 3;
            if (/prompt|message|ask|输入|提问|gemini/.test(label)) score += 3;
            if (node === document.activeElement) score += 2;

            try {
                const rect = node.getBoundingClientRect();
                if (rect.width >= 240) score += 2;
                // 聊天输入框基本都在页面下半部分
                if (rect.top > (window.innerHeight || 800) * 0.35) score += 2;
                // 必须在视口里，避免写进离屏/隐藏的编辑器
                if (rect.bottom > 0 && rect.top < (window.innerHeight || 800)) score += 2;
                else score -= 6;
            } catch (e) { /* ignore */ }

            if (score > bestScore) { best = node; bestScore = score; }
        });

        return best;
    }

    // 锚点用的发送按钮：即使当前是 disabled 状态也要拿到（空输入框时它通常是禁用的）
    function findGeminiSendButton() {
        const selectors = [
            'button[aria-label*="Send message"]',
            'button[aria-label*="Send"]',
            'button[aria-label*="发送"]',
            '[role="button"][aria-label*="Send"]',
            '[role="button"][aria-label*="发送"]',
            'button[data-test-id*="send"]'
        ];

        const candidates = [];
        selectors.forEach(selector => {
            try {
                document.querySelectorAll(selector).forEach(node => {
                    if (candidates.indexOf(node) === -1) candidates.push(node);
                });
            } catch (e) { /* ignore */ }
        });

        return candidates.find(node => isRoughlyVisible(node)) || null;
    }

    // 只判断「看不看得见」，不管 disabled（发送按钮空输入框时是禁用的）
    function isRoughlyVisible(node) {
        if (!node) return false;
        if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return false;

        const style = window.getComputedStyle ? window.getComputedStyle(node) : null;
        if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;

        try {
            const rect = node.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) return true;
        } catch (e) { /* ignore */ }

        return node.offsetParent !== null;
    }

    function composerNearSendButton() {
        const button = findGeminiSendButton();
        if (!button) return null;

        let node = button;
        for (let depth = 0; depth < 8 && node; depth++) {
            node = node.parentElement;
            if (!node) break;
            let editables = [];
            try {
                editables = Array.from(node.querySelectorAll('div[contenteditable="true"], [contenteditable="true"], textarea'));
            } catch (e) { editables = []; }
            const hit = editables.find(item => isElementVisible(item));
            if (hit) return hit;
        }
        return null;
    }

    function composerText(editor) {
        if (!editor) return '';
        if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') return editor.value || '';
        return editor.innerText || editor.textContent || '';
    }

    function pasteIntoComposer(editor, text) {
        try {
            const dataTransfer = new DataTransfer();
            dataTransfer.setData('text/plain', text);
            editor.dispatchEvent(new ClipboardEvent('paste', {
                bubbles: true,
                cancelable: true,
                clipboardData: dataTransfer
            }));
            return true;
        } catch (e) {
            return false;
        }
    }

    // 点选后可能残留脚本敲进去的纯文本「@油…」：逐字删掉。
    // 一旦技能名本身也要被删掉（说明删到 chip 了）立刻停手并返回 false。
    function removeStrayMentionText(editor, maxDeletes) {
        if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') return true;

        const limit = Math.min(Math.max(maxDeletes || 0, 0), 24);

        for (let i = 0; i < limit; i++) {
            const text = composerText(editor);
            if (text.indexOf('@') === -1) return true;

            placeCaretAtEnd(editor);
            try { document.execCommand('delete'); } catch (e) { return false; }

            if (composerText(editor).indexOf(GEM_SKILL_NAME) === -1) {
                console.warn('[视频AI] 删除残留文字时把 chip 也删掉了');
                return false;
            }
        }
        return true;
    }

    function composerHasVideo(input, videoUrl) {
        const text = composerText(input);
        if (!videoUrl) return true;
        if (text.indexOf(videoUrl) !== -1) return true;

        // 编辑器可能把链接拆成多段显示，退一步用 videoId 判断
        const id = getYouTubeVideoId(videoUrl);
        return !!(id && text.indexOf(id) !== -1);
    }

    // 点发送：等按钮可用（发出去之后按钮会变成 stop，所以拿到就点）。
    // 找不到按钮就放弃，绝不按回车——回车会直接把消息发出去。
    function clickGeminiSend(input) {
        return new Promise(resolve => {
            let attempts = 0;
            const timer = setInterval(() => {
                attempts++;

                const sendBtn = findProviderSendButton(GEM_PROVIDER);
                if (sendBtn) {
                    clearInterval(timer);
                    sendBtn.click();
                    console.info('[视频AI] 已点击发送');
                    resolve(true);
                    return;
                }

                if (attempts >= 16) {
                    clearInterval(timer);
                    console.warn('[视频AI] 没找到发送按钮，放弃自动发送');
                    resolve(false);
                }
            }, 250);
        });
    }

    // 技能 @ 列表的候选容器定义已上移到分支派发之前（见 SKILL_MENTION_SELECTORS）

    function normalizeMentionText(text) {
        return String(text || '').replace(/\s+/g, '').toLowerCase();
    }

    // name 为空时只用来判断「列表有没有弹出来」
    function findSkillMentionOption(name) {
        const wanted = normalizeMentionText(name);
        const nodes = [];

        SKILL_MENTION_SELECTORS.forEach(selector => {
            try {
                document.querySelectorAll(selector).forEach(node => {
                    if (nodes.indexOf(node) === -1) nodes.push(node);
                });
            } catch (e) { /* ignore */ }
        });

        let fallback = null;
        for (const node of nodes) {
            if (!isElementVisible(node)) continue;
            if (!wanted) return node;

            const text = normalizeMentionText(node.textContent);
            if (!text) continue;
            if (text.indexOf(wanted) !== -1) return node;
            // 名字可能被省略号截断，退一步用前三字兜底
            if (!fallback && text.indexOf(wanted.slice(0, 3)) !== -1) fallback = node;
        }
        if (fallback) return fallback;

        // 固定选择器都没命中时，按「弹层 + 文字含技能名」再搜一遍
        return wanted ? findSkillMentionByText(name) : null;
    }

    // 弹层判定用的 MENTION_LAYER_HINT 已上移到分支派发之前（TDZ）

    function looksLikePopupLayer(node) {
        let cur = node;
        for (let depth = 0; depth < 6 && cur && cur !== document.body; depth++) {
            const role = (cur.getAttribute && cur.getAttribute('role')) || '';
            if (/listbox|menu|dialog|grid|option/.test(role)) return true;

            const cls = (typeof cur.className === 'string') ? cur.className : '';
            if (cur.id && MENTION_LAYER_HINT.test(cur.id)) return true;
            if (cls && MENTION_LAYER_HINT.test(cls)) return true;

            cur = cur.parentElement;
        }
        return false;
    }

    function nodeDepth(node) {
        let depth = 0;
        let cur = node;
        while (cur && cur.parentElement) { depth++; cur = cur.parentElement; }
        return depth;
    }

    // 兜底搜索：不认容器长什么样，只要能对上名字、又不在输入框里
    // 判据：① 在弹层容器里，或者 ② 文字短到基本就是「这一个技能」（截图上那种没有
    // role 的 Skills 面板，只能靠文字长度认）
    function findSkillMentionByText(name) {
        const wanted = normalizeMentionText(name);
        if (!wanted) return null;

        let best = null;
        let bestDepth = -1;

        let all = [];
        try {
            all = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], li, button, a, div, span'));
        } catch (e) { all = []; }

        all.forEach(node => {
            if (typeof node.closest === 'function' && node.closest('[contenteditable="true"]')) return;

            const text = normalizeMentionText(node.textContent);
            if (!text || text.length > 120) return;
            if (text.indexOf(wanted) === -1) return;
            if (!isElementVisible(node)) return;

            // 名字在这段文字里占的比例够高，就认为这是个「条目」而不是整块页面
            const nameOnly = text.length <= wanted.length * 3;
            if (!nameOnly && !looksLikePopupLayer(node)) return;

            const depth = nodeDepth(node);
            if (depth > bestDepth) { best = node; bestDepth = depth; }
        });

        return best;
    }

    // 失败时把现场情况打进控制台，下次不用再猜
    function dumpMentionDiagnostics(composer) {
        try {
            const parts = [];
            parts.push('composer=' + describeNode(composer) + ' text=' + JSON.stringify(composerText(composer).slice(0, 80)));
            ['[role="listbox"]', '[role="menu"]', '[role="dialog"]', 'mat-option', '[contenteditable="true"]'].forEach(selector => {
                let count = 0;
                try { count = document.querySelectorAll(selector).length; } catch (e) { count = -1; }
                parts.push(selector + '=' + count);
            });
            console.warn('[视频AI][诊断] ' + parts.join(' | '));
        } catch (e) { /* ignore */ }
    }

    function describeNode(node) {
        if (!node) return 'null';
        const cls = (typeof node.className === 'string')
            ? node.className.split(/\s+/).filter(Boolean).slice(0, 3).join('.')
            : '';
        let rect = '';
        try {
            const box = node.getBoundingClientRect();
            rect = Math.round(box.top) + ',' + Math.round(box.width) + 'x' + Math.round(box.height);
        } catch (e) { /* ignore */ }
        return node.tagName + (node.id ? '#' + node.id : '') + (cls ? '.' + cls : '') + '[' + rect + ']';
    }

    function waitForSkillMentionOption(name, timeout) {
        return new Promise(resolve => {
            const startedAt = Date.now();
            const tick = () => {
                const hit = findSkillMentionOption(name);
                if (hit) { resolve(hit); return; }
                if (Date.now() - startedAt >= timeout) { resolve(null); return; }
                setTimeout(tick, 200);
            };
            tick();
        });
    }

    // 点选技能条目：有的实现听 mousedown，有的听 click，两套都发一遍。
    // 兜底搜索命中的可能只是条目里的一小段文字，所以先找它最近的可点击祖先。
    async function selectSkillMentionOption(input, option) {
        const clickable = (typeof option.closest === 'function')
            ? (option.closest('[role="option"], [role="menuitem"], [role="button"], li, a, button') || option)
            : option;
        const target = clickable.querySelector('[role="option"]') || clickable;

        ['pointerdown', 'mousedown', 'mouseup'].forEach(type => {
            try {
                const Ctor = (type === 'pointerdown' && window.PointerEvent) ? window.PointerEvent : MouseEvent;
                target.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window }));
            } catch (e) { /* ignore */ }
        });

        try { if (typeof target.click === 'function') target.click(); }
        catch (e) { /* ignore */ }

        await sleep(350);

        // 面板没关掉说明没点中，再点一次同一条目。
        // 这里**绝不能按回车**：面板一旦已经关了，回车就是「发送」，
        // 会把还没拼上链接的半成品发出去（1.9.4 就是这么翻的车）。
        if (findSkillMentionOption(GEM_SKILL_NAME)) {
            console.warn('[视频AI] 技能列表未关闭，再点一次');
            try { if (typeof target.click === 'function') target.click(); }
            catch (e) { /* ignore */ }
            await sleep(350);
        }
    }

    function caretInside(editor) {
        try {
            const selection = window.getSelection();
            const anchor = selection && selection.anchorNode;
            return !!(anchor && editor.contains(anchor));
        } catch (e) {
            return false;
        }
    }

    function placeCaretAtEnd(editor) {
        try {
            editor.focus();
            const selection = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(editor);
            range.collapse(false);
            selection.removeAllRanges();
            selection.addRange(range);
            return true;
        } catch (e) {
            return false;
        }
    }

    // 模拟真人敲一个字符：先补 keydown/keypress，再插字，最后 keyup。
    // 有些 @ 菜单只听 keydown 打开（不依赖文本变化），只插文本会弹不出来。
    function typeEditableChar(editor, char) {
        dispatchKeyEvent(editor, 'keydown', char);
        dispatchKeyEvent(editor, 'keypress', char);
        insertEditableText(editor, char);
        dispatchKeyEvent(editor, 'keyup', char);
    }

    function dispatchKeyEvent(editor, type, char) {
        try {
            editor.dispatchEvent(new KeyboardEvent(type, {
                bubbles: true,
                cancelable: true,
                key: char,
                code: char === '@' ? 'Digit2' : '',
                text: char
            }));
        } catch (e) { /* ignore */ }
    }

    // 等价于「真人敲字」：不整体覆盖，只在光标处插入，并补一次 input 事件
    function insertEditableText(editor, text) {
        if (!text) return;
        if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
            const proto = editor.tagName === 'TEXTAREA'
                ? window.HTMLTextAreaElement.prototype
                : window.HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            const next = (editor.value || '') + text;
            if (setter) setter.call(editor, next);
            else editor.value = next;
            if (editor.setSelectionRange) editor.setSelectionRange(next.length, next.length);
            editor.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: text
            }));
            return;
        }

        if (!caretInside(editor)) placeCaretAtEnd(editor);

        let inserted = false;
        try { inserted = document.execCommand('insertText', false, text); } catch (e) { inserted = false; }

        if (!inserted) {
            try {
                const selection = window.getSelection();
                if (selection && selection.rangeCount) {
                    const range = selection.getRangeAt(0);
                    range.deleteContents();
                    const node = document.createTextNode(text);
                    range.insertNode(node);
                    range.setStartAfter(node);
                    range.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(range);
                } else {
                    editor.appendChild(document.createTextNode(text));
                }
            } catch (e) {
                editor.textContent = (editor.textContent || '') + text;
            }

            editor.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: text
            }));
        }
    }

    // 换行：优先 insertLineBreak（富文本编辑器认这个），不行再退纯文本换行/空格
    function insertEditableLineBreak(editor) {
        if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
            insertEditableText(editor, '\n');
            return;
        }

        let ok = false;
        try { ok = document.execCommand('insertLineBreak', false, null); } catch (e) { ok = false; }
        if (ok && hasLineBreak(editor)) return;

        insertEditableText(editor, '\n');
        if (hasLineBreak(editor)) return;

        // 实在换不了行就空格隔开，Gemini 一样能识别技能 + 链接
        insertEditableText(editor, ' ');
    }

    function hasLineBreak(editor) {
        try {
            if (/\n/.test(editor.innerText || '')) return true;
            return !!editor.querySelector('br');
        } catch (e) {
            return false;
        }
    }

    // 发送逻辑见 clickGeminiSend()（在 Gemini Skill 区块里，带「发完确认」）

    // 注入失败时给一条可见提示：内容已在剪贴板 / 输入框，手动补一下即可
    function showGeminiFallbackToast(message) {
        try {
            const box = document.createElement('div');
            box.textContent = message ||
                ('未能自动唤起技能：内容已复制，请粘贴后从 @ 列表选中「' + GEM_SKILL_NAME + '」再发送');
            box.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);' +
                'z-index:2147483647;background:#1a73e8;color:#fff;padding:10px 16px;' +
                'border-radius:8px;font:14px/1.4 sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.25);';
            (document.body || document.documentElement).appendChild(box);
            setTimeout(() => { if (box.parentNode) box.remove(); }, 8000);
        } catch (e) { /* ignore */ }
    }

    // ================================================================
    //  Google AI 模式（无字幕视频的兜底方案）
    // ================================================================
    function isGoogleAiModePage() {
        if (!/(^|\.)google\.com$/.test(location.hostname)) return false;
        if (!location.pathname.startsWith('/search')) return false;
        try {
            return new URLSearchParams(location.search).get('udm') === '50';
        } catch (e) {
            return /[?&]udm=50(?:&|$)/.test(location.search);
        }
    }

    function findGoogleSearchInput() {
        const selectors = [
            'textarea[name="q"]',
            'textarea[aria-label]',
            'input[name="q"]',
            'textarea',
            'div[contenteditable="true"][role="textbox"]',
            'div[contenteditable="true"]'
        ];
        for (const selector of selectors) {
            try {
                const found = pickVisible(document.querySelectorAll(selector));
                if (found) return found;
            } catch (e) { /* ignore */ }
        }
        return null;
    }

    function fillGoogleInput(input, text) {
        fillProviderInput(input, text);
        input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }));
    }

    function findGoogleSubmitButton(input) {
        let node = input;
        for (let depth = 0; depth < 6 && node; depth++) {
            node = node.parentElement;
            if (!node) break;
            const buttons = node.querySelectorAll('button, [role="button"]');
            for (const button of buttons) {
                if (!isElementVisible(button)) continue;
                if (button.getAttribute('aria-disabled') === 'true' || button.disabled) continue;
                const label = (
                    (button.getAttribute('aria-label') || '') + ' ' +
                    (button.getAttribute('title') || '') + ' ' +
                    (button.textContent || '')
                ).toLowerCase();
                if (/发送|send|submit|搜索|search/.test(label)) return button;
            }
        }
        return document.querySelector('#gbg5') || null;
    }

    function submitGoogleQuery(input, text) {
        // 优先点搜索框附近看起来像提交的按钮，避免误点麦克风/图片按钮
        const sendBtn = findGoogleSubmitButton(input);
        if (sendBtn) {
            sendBtn.click();
            return true;
        }

        const form = input.closest && input.closest('form');
        if (form && form.requestSubmit) {
            try {
                form.requestSubmit();
                return true;
            } catch (e) { /* 继续尝试其他方式 */ }
        }
        if (form) {
            try {
                form.submit();
                return true;
            } catch (e) { /* 继续 */ }
        }

        // 回退：直接跳转到新的 AI 模式查询地址
        location.href = buildGoogleUrl(text, 'udm=50&aep=42');
        return true;
    }

    function waitForGoogleInput(timeout = 20000) {
        return new Promise(resolve => {
            const existing = findGoogleSearchInput();
            if (existing) {
                resolve(existing);
                return;
            }

            let done = false;
            const finish = (element) => {
                if (done) return;
                done = true;
                try { observer.disconnect(); } catch (e) { /* ignore */ }
                if (timer) clearTimeout(timer);
                resolve(element);
            };

            const observer = new MutationObserver(() => {
                const element = findGoogleSearchInput();
                if (element) finish(element);
            });

            if (document.body) {
                observer.observe(document.body, { childList: true, subtree: true });
            }

            const timer = setTimeout(() => finish(findGoogleSearchInput()), timeout);
        });
    }

    // 按 q 参数里携带的视频链接认领任务：连开多个标签页也不会串
    function findMyGoogleTask() {
        let q = '';
        try { q = new URLSearchParams(location.search).get('q') || ''; } catch (e) { return null; }
        if (!q) return null;

        let tasks = null;
        try { tasks = GM_getValue(GOOGLE_TASKS_KEY, {}); } catch (e) { return null; }
        if (!tasks || typeof tasks !== 'object' || Array.isArray(tasks)) return null;

        const now = Date.now();
        let hit = null;
        let dirty = false;

        Object.keys(tasks).forEach(videoUrl => {
            const task = tasks[videoUrl];
            if (!task || !task.prompt || now - (Number(task.timestamp) || 0) > TASK_TTL) {
                delete tasks[videoUrl];
                dirty = true;
                return;
            }
            if (!hit && videoUrl && q.includes(videoUrl)) hit = { videoUrl: videoUrl, prompt: task.prompt };
        });

        // 一次性消费：页面已经拿到（或即将修补）这份提示词
        if (hit) {
            delete tasks[hit.videoUrl];
            dirty = true;
        }
        if (dirty) {
            try { GM_setValue(GOOGLE_TASKS_KEY, tasks); } catch (e) { /* ignore */ }
        }
        return hit;
    }

    function normalizeQueryText(text) {
        return String(text || '').replace(/\s+/g, ' ').trim();
    }

    // 只比开头不够：超长 q 被 Google 截断时开头仍在、尾部会丢
    function promptAlreadyDelivered(prompt) {
        let rawQuery = '';
        try { rawQuery = new URLSearchParams(location.search).get('q') || ''; } catch (e) { return true; }
        const q = normalizeQueryText(rawQuery);
        const full = normalizeQueryText(prompt);
        if (!full) return true;
        return q.includes(full.slice(0, 60)) && q.includes(full.slice(-40));
    }

    function runGoogleAiMode() {
        if (googleAiModeRunning) return;

        // 清理旧版本（短查询 + 单 key）遗留在油猴存储里的值
        GOOGLE_LEGACY_KEYS.forEach(key => {
            try { GM_deleteValue(key); } catch (e) { /* ignore */ }
        });

        const found = findMyGoogleTask();
        if (!found) return;

        googleAiModeRunning = true;
        console.info('[视频AI] Google AI 模式启动:', found.videoUrl);

        // 正常情况：完整提示词已随 q 送达，什么都不做，避免重复提交出双份回答
        if (promptAlreadyDelivered(found.prompt)) {
            console.info('[视频AI] 提示词已随 q 送达，无需修补');
            return;
        }

        // 兜底：q 被重定向弄丢或被截断时，重新填入完整提示词并提交
        console.warn('[视频AI] q 里没有完整提示词，开始修补');
        waitForGoogleInput(20000).then(input => {
            if (!input) {
                console.warn('[视频AI] 未找到 Google 搜索框，提示词已复制到剪贴板');
                return;
            }
            setTimeout(() => {
                fillGoogleInput(input, found.prompt);
                setTimeout(() => submitGoogleQuery(input, found.prompt), 600);
            }, 1200);
        });
    }

    // ================================================================
    //  AI 模型页面：自动填入并发送
    // ================================================================
    function normalizeTask(raw, providerId) {
        if (!raw) return null;
        if (typeof raw === 'string') {
            return { content: raw, timestamp: Date.now(), provider: providerId };
        }
        if (raw && raw.content) return raw;
        return null;
    }

    function findTaskForProvider(provider) {
        const matches = [];

        Object.values(TASK_KEYS).forEach(key => {
            let raw = null;
            try { raw = GM_getValue(key, null); } catch (e) { return; }

            const task = normalizeTask(raw, provider.id);
            if (!task) return;

            // 任务指定了别的模型：保留给目标页面，不在这里消费
            if (task.provider && task.provider !== provider.id) return;

            const timestamp = Number(task.timestamp) || 0;
            if (!timestamp || Date.now() - timestamp > TASK_TTL) {
                try { GM_deleteValue(key); } catch (e) { /* ignore */ }
                return;
            }

            matches.push({ key, task });
        });

        // B站和 YouTube 同时有待发送任务时，优先最新的
        matches.sort((a, b) => (Number(b.task.timestamp) || 0) - (Number(a.task.timestamp) || 0));
        return matches[0] || null;
    }

    function runProviderPage(provider) {
        const pending = findTaskForProvider(provider);
        if (!pending) return;

        const { key, task } = pending;
        console.info('[视频AI] 检测到任务:', provider.name, '长度:', task.content.length);

        waitForProviderInput(provider, 20000).then(input => {
            if (!input) {
                console.warn('[视频AI] 未找到输入框:', provider.name);
                try {
                    alert('未能自动填入 ' + provider.name + '：输入框加载失败。总结内容已复制到剪贴板，请手动粘贴发送。');
                } catch (e) { /* ignore */ }
                return;
            }

            // 页面可能发生过跳转/重载，填入前重新确认任务还在
            let latestRaw = null;
            try { latestRaw = GM_getValue(key, null); } catch (e) { latestRaw = null; }

            const latestTask = normalizeTask(latestRaw, provider.id);
            if (!latestTask || !latestTask.content) return;
            if (latestTask.provider && latestTask.provider !== provider.id) return;
            if (latestTask.content !== task.content) return;

            const latestTimestamp = Number(latestTask.timestamp) || 0;
            if (!latestTimestamp || Date.now() - latestTimestamp > TASK_TTL) {
                try { GM_deleteValue(key); } catch (e) { /* ignore */ }
                return;
            }

            // 一次性消费
            try { GM_deleteValue(key); } catch (e) { /* ignore */ }
            setTimeout(() => fillAndSendProvider(provider, input, latestTask.content), 600);
        });
    }

    function isElementVisible(node) {
        if (!node) return false;
        if (node.disabled) return false;
        if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return false;

        const style = window.getComputedStyle ? window.getComputedStyle(node) : null;
        if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;

        if (node.offsetParent !== null) return true;

        try {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        } catch (e) {
            return false;
        }
    }

    function pickVisible(nodes) {
        return Array.from(nodes || []).find(node => isElementVisible(node)) || null;
    }

    function findProviderInput(provider) {
        for (const selector of provider.inputSelectors || []) {
            try {
                const picked = pickVisible(document.querySelectorAll(selector));
                if (picked) return picked;
            } catch (e) { /* ignore */ }
        }

        const generic = [
            ...document.querySelectorAll('textarea'),
            ...document.querySelectorAll('[contenteditable="true"]'),
            ...document.querySelectorAll('[role="textbox"]')
        ];
        return pickVisible(generic);
    }

    function waitForProviderInput(provider, timeout = 20000) {
        return new Promise(resolve => {
            const existing = findProviderInput(provider);
            if (existing) {
                resolve(existing);
                return;
            }

            let done = false;
            let timer = null;

            const finish = (element) => {
                if (done) return;
                done = true;
                try { observer.disconnect(); } catch (e) { /* ignore */ }
                if (timer) clearTimeout(timer);
                resolve(element);
            };

            const observer = new MutationObserver(() => {
                const element = findProviderInput(provider);
                if (element) finish(element);
            });

            if (document.body) {
                observer.observe(document.body, { childList: true, subtree: true });
            }

            timer = setTimeout(() => finish(findProviderInput(provider)), timeout);
        });
    }

    function fillProviderInput(input, text) {
        input.focus();

        if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
            const proto = input.tagName === 'TEXTAREA'
                ? window.HTMLTextAreaElement.prototype
                : window.HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(input, text);
            else input.value = text;

            input.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: text
            }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            if (input.setSelectionRange) input.setSelectionRange(text.length, text.length);
            return;
        }

        // contenteditable / ProseMirror
        let inserted = false;
        try {
            const selection = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(input);
            selection.removeAllRanges();
            selection.addRange(range);
            inserted = document.execCommand('insertText', false, text);
        } catch (e) {
            inserted = false;
        }

        if (!inserted || !(input.textContent || '').trim()) {
            try {
                const dataTransfer = new DataTransfer();
                dataTransfer.setData('text/plain', text);
                input.dispatchEvent(new ClipboardEvent('paste', {
                    bubbles: true,
                    cancelable: true,
                    clipboardData: dataTransfer
                }));
            } catch (e) { /* ignore */ }
        }

        if (!(input.textContent || '').trim()) {
            try {
                input.innerText = text;
                if (!(input.textContent || '').trim()) input.textContent = text;
            } catch (e) {
                input.textContent = text;
            }
        }

        input.dispatchEvent(new InputEvent('input', {
            bubbles: true,
            cancelable: true,
            inputType: 'insertText',
            data: text
        }));
    }

    function findProviderSendButton(provider) {
        for (const selector of provider.sendSelectors || []) {
            try {
                const picked = pickVisible(document.querySelectorAll(selector));
                if (picked && picked.getAttribute('aria-disabled') !== 'true') return picked;
            } catch (e) { /* ignore */ }
        }

        const generic = Array.from(document.querySelectorAll('button, [role="button"]'));
        for (const node of generic) {
            if (node.disabled || node.getAttribute('aria-disabled') === 'true') continue;
            if (!isElementVisible(node)) continue;
            const label = (
                (node.getAttribute('aria-label') || '') + ' ' +
                (node.getAttribute('title') || '') + ' ' +
                (node.textContent || '')
            ).toLowerCase();
            if (/发送|send|submit/.test(label)) return node;
        }
        return null;
    }

    function fillAndSendProvider(provider, input, text) {
        console.info('[视频AI] 开始填充:', provider.name, '长度:', text.length);
        fillProviderInput(input, text);

        let attempts = 0;
        const timer = setInterval(() => {
            attempts++;

            const sendBtn = findProviderSendButton(provider);
            if (sendBtn) {
                clearInterval(timer);
                sendBtn.click();
                console.info('[视频AI] 已点击发送');
                return;
            }

            if (attempts >= 20) {
                clearInterval(timer);
                pressEnter(input);
                console.info('[视频AI] 未找到发送按钮，尝试回车');
            }
        }, 250);
    }

    function pressEnter(input) {
        const options = {
            bubbles: true,
            cancelable: true,
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13
        };
        input.dispatchEvent(new KeyboardEvent('keydown', options));
        input.dispatchEvent(new KeyboardEvent('keypress', options));
        input.dispatchEvent(new KeyboardEvent('keyup', options));
    }

})();

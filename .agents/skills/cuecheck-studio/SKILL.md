---
name: cuecheck-studio
description: Build, modify, test and review the CueCheck bilingual subtitle editor for Anna OS, including SRT and WebVTT alignment, local QA, video sync, exports and opt-in Anna assistance. Use for CueCheck product development or acceptance testing. Exclude ordinary subtitle translation and unrelated projects.
---

# CueCheck 开发与验收

为剪辑师保住三件事。原始文件不变，发现的问题可以精确跳转，模型不可用时仍能拿到完整成品。增量任务只处理本次受影响的功能。

## 选择工作方式

- 改规则、时间轴、视频同步、导入导出时读 [字幕规则](references/subtitles.md)。先用一对极小字幕复现失败（红），再写最小纯函数或状态转换使其通过（绿），整理并全量回归（重构），最后接 UI。
- 做界面时先制定紧凑的色彩/字体/布局设计令牌并排除 AI 模板套路（无营销首屏、无全大写标签、无装饰渐变与卡片堆砌），让一段带错的字幕打开即可编辑。顶部放文件、撤销、重做、查找、导出；中心让原文、译文与时间码同屏可读，侧栏只放当前问题和可采取的动作；视频区按需展开。中文、英文及窄屏都要能回到刚才的行。用独立图标或文字区分状态，时间码用等宽数字（`tabular-nums`）。先检查焦点、IME 合成、滚动、快捷键和误触，再做真实窗口截图复查。
- 涉及模型、宿主、额度或发布检查时读 [Anna 接入](references/anna.md)。先证明人工路径 0 次模型调用且 0 Energy 消耗，再启用用户明确选中的辅助操作。调用 `anna.llm.complete` 时显式分离系统指令与用户数据，设 `thinking: false` 并拒绝 `stopReason !== "endTurn"` 的截断或过滤响应。AI 建议独立于已提交编辑，项目或相关片段变化即失效。
- 做首次交付或回归时读 [验收剧本](references/acceptance.md)。在真实浏览器等待可见状态后实际上传测试文件、编辑并捕获真实下载文件，检查文件内容而非仅看截图。用 [英文样例](assets/source.en.srt) 和 [中文样例](assets/target.zh.vtt) 触发问题，用 [独立回读器](scripts/check-exports.mjs) 检验标准修复流程，其他场景另写针对性断言。

## 每次改动都留下证据

1. 用一句话描述用户会看到的改进，给出一条会失败的例子。针对业务或缺陷先运行测试确认因目标行为缺失而失败，再写最少可用实现、通过全量测试并整理代码。纯视觉微调使用真实窗口截图和键盘走查。
2. 编辑采用可逆事务。保留稳定内部 ID、整数毫秒时间和原文快照。校验结果按当前版本增量重算。不可把读写、渲染、计费、模型调用揉进同一个模块。
3. 实际走到交付物，区分单元测试、本地无 AI 浏览器实测、模拟 AI 护栏实测、Anna 宿主实测与平台限制。用新鲜命令输出、退出码和真实下载文件支撑完成声明；模拟响应无法证明真实扣费或宿主可用。
4. 新鲜证据优先。按影响范围复跑单测、浏览器用例、导出回读、构建和 `anna-app validate --strict`。记录本次改动 → 对应用例 → 结果或未测原因。实测失败就修正后复测，不得删用例、放宽阈值或替换用户材料来制造通过。

## 上游技能溯源与融合边界

以下四个上游技能在独立临时参考目录核验安装并提炼融合，主工程仅注册 `cuecheck-studio` 一项，不拼接原文、不带入无关脚本或全局配置，且技能目录绝不进入 Anna 发布包或发送给运行时模型：

- [frontend-design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md)（`anthropics/skills` @ `c82f95bc`，hash `83485963700b`）：取两步设计令牌、去模板化视觉秩序、精准动词微文案与真实截图自查；舍首屏营销大标题与装饰动效。
- [webapp-testing](https://github.com/anthropics/skills/blob/main/skills/webapp-testing/SKILL.md)（`anthropics/skills` @ `c82f95bc`，hash `48cd9a742a59`）：取先侦察再操作、可见态等待、真实文件上传下载与 console/pageerror 捕获；舍强制 Python 包装，改用项目原生 Playwright。
- [test-driven-development](https://github.com/obra/superpowers/blob/main/skills/test-driven-development/SKILL.md)（`obra/superpowers` @ `522986da`，hash `2782702b2cf6`）：取确定性规则的红→绿→重构铁律与全套回归；纯像素微调不绑脆弱单测。
- [verification-before-completion](https://github.com/obra/superpowers/blob/main/skills/verification-before-completion/SKILL.md)（`obra/superpowers` @ `522986da`，hash `09b0e3a4689c`）：取“新鲜证据先于完成声明”门禁与分级实测标注；舍重复阶段汇报。

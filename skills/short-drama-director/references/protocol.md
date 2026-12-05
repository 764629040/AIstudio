# 导演台通用 Agent 读写协议（适配任意 Agent）

任何 Agent 只要能读写本地剧库文件夹（或调用导演台 MCP Server），都能与导演台实时联动。

## 1. 剧目录总线结构

```text
/Volumes/SD/VSCode/豆包/AI 短剧/《剧名》/
├── 00_立项/ ～ 05_成片/        # 人类可读产物（剪辑软件直接拖用）
└── .pipeline/                  # 导演台实时同步的机器协作区
    ├── context_brief.md        # ★ 导演台实时合成的引导简报（Agent 首选必读）
    ├── state.json              # 当前步、闸门状态、★采用映射、S7 协议选择
    ├── inbox.json              # 导演台 → Agent 的待处理指令队列
    └── outbox.json             # Agent → 导演台的实时执行状态回执
```

## 2. 标准协作循环（无论 MCP 还是纯文件）

1. **读引导**：读取 `.pipeline/context_brief.md`（或调用 MCP `director_get_brief`），确认当前步骤、角色权限、人工退回批注、已锁定 `★采用` 图、资产波及提醒与机审红灯项。
2. **领任务**：读取 `.pipeline/inbox.json` 中 `status === "pending"` 的任务（MCP 调 `director_get_inbox`）。
   - 常见任务类型：`reject_and_revise`（按人工批注返修）、`request_generate`（按已审定提示词触发生成）、`sync_asset_linkage`（S4 `★` 资产变更后复核下游 S5/S7）、`import_recorded`（整理吸收留档素材）、`absorb_sample`（拆解用户投喂的参考画面与提示词并沉淀至技能 `library/`）。
3. **安全写版本 + 自检**：
   - 接入 MCP 时直接调用 `director_save_version`（自动递增 `_v01 → _v02`、写入 `变更记录.md` 并同步返回机审结果），或调用 `director_run_lint` 单独复检；
   - 纯本地文件 Agent 则按 `_vNN` 落盘到对应目录，由导演台自动热更新并机审。
4. **交回执**：确认 0 拦截后将已完成的 `inbox.json` 任务改为 `done` 并更新 `outbox.json`（MCP 下调 `director_complete_task`）。

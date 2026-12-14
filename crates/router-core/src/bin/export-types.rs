use router_core::context::compaction::ContextStatus;
use router_core::core::attachments::ImageAttachment;
use router_core::core::code_agent::{CodeState, Proposal, ProposalResult, ProposalStatus};
use router_core::core::code_automation::{Goal, GoalAudit, Schedule, ScheduledRun};
use router_core::core::code_files::CodeFile;
use router_core::core::code_git::{
    GitAction, GitBranch, GitCommit, GitFile, GitOperation, GitState,
};
use router_core::core::code_mcp::{McpServer, McpTool, McpTransport};
use router_core::core::code_runs::integration::IntegrationReview;
use router_core::core::code_runs::{MultiRun, RunEntry, RunModel, Worktree};
use router_core::core::code_skills::SkillInfo;
use router_core::core::code_terminal::{TerminalCommand, TerminalRead, TerminalSession};
use router_core::core::code_workbench::{
    AgentMode, CodeProjectInfo, ItemKind, ProjectItem, SessionOptions, WorkbenchState,
};
use router_core::core::git_hosts::{
    GitAccount, GitBinding, GitHostItem, GitHostKind, GitHostPage, GitHostState, GitMutation,
};
use router_core::core::git_identities::{GitIdentity, GitIdentityState};
use router_core::core::interaction::*;
use router_core::core::state::ProviderOperation;
use router_core::execution::{
    install::{InstallProgress, InstallResult, InstallSnapshot},
    runtime::RuntimeOffer,
};
use router_core::{
    core::models::*,
    database::legacy::*,
    providers::{
        accounts::{AccountUsage, ProviderAccount, UsageWindow},
        agents::{AgentConnection, AgentModel},
        catalog::{Catalog, CatalogProvider, Model},
    },
    render::*,
    transport::acp::*,
};
use ts_rs::{Config, TS};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cfg = Config::default().with_large_int("number");
    let mut output =
        String::from("// Generated from Rust by npm run types:generate. Do not edit.\n");
    macro_rules! emit { ($($ty:ty),+ $(,)?) => { $(output.push_str("export "); output.push_str(&<$ty>::decl(&cfg)); output.push('\n');)+ }; }
    emit!(
        serde_json::Value,
        Token,
        CodeLine,
        Node,
        Block,
        BlockDiff,
        ActiveChatInfo,
        Conversation,
        ConversationContext,
        Message,
        ConversationDetail,
        ProviderConfig,
        Settings,
        ProviderStatus,
        ProviderOperation,
        Memory,
        MemoryInput,
        ChatInput,
        DocumentInput,
        ImageAttachment,
        SkillInfo,
        GitIdentity,
        GitIdentityState,
        GitHostKind,
        GitAccount,
        GitBinding,
        GitHostState,
        GitHostItem,
        GitHostPage,
        GitMutation,
        GitFile,
        GitCommit,
        GitBranch,
        GitState,
        GitAction,
        GitOperation,
        AgentMode,
        SessionOptions,
        ItemKind,
        ProjectItem,
        CodeProjectInfo,
        WorkbenchState,
        TerminalCommand,
        TerminalSession,
        TerminalRead,
        McpServer,
        McpTool,
        McpTransport,
        IntegrationReview,
        Worktree,
        RunModel,
        RunEntry,
        MultiRun,
        Goal,
        GoalAudit,
        Schedule,
        ScheduledRun,
        CodeState,
        CodeFile,
        Proposal,
        ProposalResult,
        ProposalStatus,
        QuestionOption,
        ApplicationTool,
        InteractionReplyKind,
        InteractionReply,
        InteractionRequest,
        InteractionState,
        ActionReceipt,
        ContextStatus,
        ImportPreview,
        ImportReport,
        PermissionOption,
        PermissionRequest,
        AgentEvent,
        Catalog,
        CatalogProvider,
        Model,
        AgentModel,
        AgentConnection,
        ProviderAccount,
        AccountUsage,
        UsageWindow,
        RuntimeOffer,
        InstallProgress,
        InstallSnapshot,
        InstallResult
    );
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/bindings.ts");
    std::fs::write(path, output)?;
    Ok(())
}

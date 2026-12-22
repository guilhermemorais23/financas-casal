// ============================================================================
// CONTA E GRUPO: ajustes, um assunto por vez
// ============================================================================
// No celular é uma lista de assuntos; tocar abre só aquele. No PC a lista fica
// do lado e o assunto aberto ao lado dela. O orçamento tem tela própria.
// ============================================================================
import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { apiRequest, ApiError } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { useToast } from "../components/ToastProvider";
import { AppLayout } from "../layouts/AppLayout";
import { personColor, personTint } from "../utils/categoryColor";
import { Icon, type IconName } from "../components/Icon";
import { DEFAULT_GROUP_EMOJI, DEFAULT_GROUP_NAME, groupLabel, useMyGroups } from "../components/GroupSwitcher";
import { useConfirm } from "../components/ConfirmDialog";
import { ImportRulesCard } from "../components/ImportRulesCard";
import { PushSettingsCard } from "../components/PushSettingsCard";
import { ImportStatementModal } from "../components/ImportStatementModal";
import { CategoryIcon } from "../components/CategoryIcon";
import { categoryTypeOf, withSubcategories, type CategoryType } from "../utils/categories";
import { useIsDesktop } from "../hooks/useIsDesktop";
import { useTheme } from "../hooks/useTheme";
import { isModuleOn, MODULE_INFO, MODULE_KEYS, reopenOnboarding, type ModuleKey, type Preferences } from "../utils/preferences";

interface AccountRow {
  id: string;
  type: "personal" | "joint";
  name: string;
  emoji: string | null;
  balance: number;
}

interface MemberRow {
  id: string;
  displayName: string;
}

interface GroupResponse {
  group: { id: string; nickname: string | null; emoji: string | null };
  accounts: AccountRow[];
  members: MemberRow[];
  pendingInviteToken: string | null;
}

interface CategoryRow {
  id: string;
  groupId: string | null;
  name: string;
  emoji: string | null;
  isDefault: boolean;
  type?: CategoryType;
  parentId?: string | null;
}

type SectionId = "convite" | "categorias" | "extrato" | "avisos" | "assistente" | "funcoes" | "aparencia" | "seguranca";

const SECTIONS: { id: SectionId; block: "grupo" | "app" | "conta"; title: string; icon: IconName }[] = [
  { id: "convite", block: "grupo", title: "Grupo e convite", icon: "users" },
  { id: "categorias", block: "grupo", title: "Categorias", icon: "tag" },
  { id: "extrato", block: "grupo", title: "Banco e extrato", icon: "bank" },
  { id: "avisos", block: "app", title: "Avisos no celular", icon: "bell" },
  { id: "assistente", block: "app", title: "Assistente", icon: "chat" },
  { id: "funcoes", block: "app", title: "Funções do app", icon: "grid" },
  { id: "aparencia", block: "app", title: "Aparência", icon: "moon" },
  { id: "seguranca", block: "conta", title: "Segurança", icon: "lock" },
];

export function AccountPage() {
  const { user, token, logout, refreshUser, revokeAllSessions, deleteAccount, setPreferences } = useAuth();
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const [group, setGroup] = useState<GroupResponse | null>(null);
  const [categories, setCategories] = useState<CategoryRow[] | null>(null);
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [editCategoryName, setEditCategoryName] = useState("");
  const [editCategoryEmoji, setEditCategoryEmoji] = useState("");
  const [categoryActionId, setCategoryActionId] = useState<string | null>(null);
  // Função Planilha: criar subcategoria dentro de uma categoria.
  const [addingSubFor, setAddingSubFor] = useState<string | null>(null);
  const [subName, setSubName] = useState("");
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [isInviting, setIsInviting] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [importsDone, setImportsDone] = useState(0);
  const [isLeaving, setIsLeaving] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [isSavingGroup, setIsSavingGroup] = useState(false);
  const [groupNameInput, setGroupNameInput] = useState("");
  const [groupEmojiInput, setGroupEmojiInput] = useState("");
  const { groups: myGroups, reload: reloadMyGroups } = useMyGroups();
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [isRevokingSessions, setIsRevokingSessions] = useState(false);
  const [telegramCode, setTelegramCode] = useState<string | null>(null);
  const [isGeneratingCode, setIsGeneratingCode] = useState(false);
  const [whatsappCode, setWhatsappCode] = useState<string | null>(null);
  const [isGeneratingWhatsappCode, setIsGeneratingWhatsappCode] = useState(false);

  // Funções do app: cada interruptor salva na hora (PATCH) e volta se falhar.
  const modulesFrom = (preferences: Preferences | null | undefined) =>
    Object.fromEntries(MODULE_KEYS.map((key) => [key, isModuleOn(preferences, key)])) as Record<ModuleKey, boolean>;
  const [modules, setModules] = useState(() => modulesFrom(user?.preferences));
  useEffect(() => {
    setModules(modulesFrom(user?.preferences));
  }, [user?.preferences]);

  async function handleToggleModule(key: ModuleKey) {
    const next = !modules[key];
    setModules((current) => ({ ...current, [key]: next }));
    try {
      const preferences = await apiRequest<Preferences>("/me/preferences/modules", {
        method: "PATCH",
        token,
        body: { [key]: next },
      });
      setPreferences(preferences);
    } catch (err) {
      setModules((current) => ({ ...current, [key]: !next }));
      showToast(err instanceof ApiError ? err.message : "Não deu pra salvar agora", { variant: "error" });
    }
  }

  async function load() {
    const [groupRes, categoriesRes] = await Promise.all([
      apiRequest<GroupResponse>("/groups/me", { token }),
      apiRequest<CategoryRow[]>("/categories", { token }),
    ]);
    setGroup(groupRes);
    setCategories(categoriesRes);
  }

  function startEditCategory(category: CategoryRow) {
    setEditingCategoryId(category.id);
    setEditCategoryName(category.name);
    setEditCategoryEmoji(category.emoji ?? "");
  }

  async function handleSaveCategoryEdit(categoryId: string) {
    if (!editCategoryName.trim()) return;
    setError(null);
    setCategoryActionId(categoryId);
    try {
      await apiRequest(`/categories/${categoryId}`, {
        method: "PATCH",
        token,
        body: { name: editCategoryName.trim(), emoji: editCategoryEmoji.trim() || null },
      });
      setEditingCategoryId(null);
      showToast("Categoria atualizada");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível salvar a categoria");
    } finally {
      setCategoryActionId(null);
    }
  }

  async function handleAddSubcategory(parentId: string) {
    if (!subName.trim()) return;
    setCategoryActionId(parentId);
    try {
      await apiRequest("/categories", { method: "POST", token, body: { name: subName.trim(), parentId } });
      showToast("Subcategoria criada");
      setSubName("");
      setAddingSubFor(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível criar a subcategoria");
    } finally {
      setCategoryActionId(null);
    }
  }

  async function handleDeleteCategory(categoryId: string) {
    const category = categories?.find((c) => c.id === categoryId);
    const confirmed = await confirm({
      title: "Excluir categoria?",
      // O backend move o que usava ela pra "Receita" (se for de receita) ou "Outros".
      body:
        category && categoryTypeOf(category) === "income"
          ? "As entradas que usam ela passam pra Receita. Nada é apagado."
          : "Os lançamentos que usam ela passam pra Outros. Nada é apagado.",
      confirmLabel: "Excluir",
    });
    if (!confirmed) return;

    setError(null);
    setCategoryActionId(categoryId);
    try {
      await apiRequest(`/categories/${categoryId}`, { method: "DELETE", token });
      showToast("Categoria excluída");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível excluir a categoria");
    } finally {
      setCategoryActionId(null);
    }
  }

  useEffect(() => {
    load();
  }, [token]);

  // Conectar conta (Pluggy) liberado no servidor: o botão perde o "Em breve".
  const [bankReady, setBankReady] = useState(false);
  useEffect(() => {
    apiRequest<{ configured: boolean; allowed: boolean }>("/open-finance/status", { token })
      .then((status) => setBankReady(status.configured && status.allowed))
      .catch(() => setBankReady(false));
  }, [token]);

  // A seção aberta fica no endereço (#categorias): o voltar do celular volta
  // pra lista, e "Convidar" no menu cai direto em #convite. O orçamento, que
  // já morou aqui, tem tela própria.
  const { hash } = useLocation();
  const isDesktop = useIsDesktop();
  const asked = SECTIONS.find((section) => section.id === hash.slice(1))?.id ?? null;
  const open = asked ?? (isDesktop ? "convite" : null);
  useEffect(() => {
    if (hash === "#orcamento") navigate("/orcamento", { replace: true });
  }, [hash, navigate]);
  useEffect(() => {
    setError(null);
    window.scrollTo(0, 0);
  }, [asked]);

  function copyInvite() {
    if (!group?.pendingInviteToken) return;
    const link = `${window.location.origin}/invite/${group.pendingInviteToken}`;
    navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function handleNewInvite() {
    setError(null);
    setIsInviting(true);
    try {
      await apiRequest("/groups/invite", { method: "POST", token });
      showToast("Convite gerado");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível gerar o convite");
    } finally {
      setIsInviting(false);
    }
  }

  async function handleRemoveMember(memberId: string, memberName: string) {
    const confirmed = await confirm({
      title: `Remover ${memberName} do grupo?`,
      body: "A conta pessoal some do grupo, mas nada é apagado. A pessoa pode criar ou entrar em outro grupo depois.",
      confirmLabel: "Remover",
    });
    if (!confirmed) return;

    setError(null);
    setRemovingMemberId(memberId);
    try {
      await apiRequest(`/groups/members/${memberId}`, { method: "DELETE", token });
      showToast(`${memberName} saiu do grupo`, { variant: "info" });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível remover essa pessoa");
    } finally {
      setRemovingMemberId(null);
    }
  }

  function startRename() {
    setGroupNameInput(group?.group.nickname ?? "");
    setGroupEmojiInput(group?.group.emoji ?? "");
    setIsRenaming(true);
  }

  async function handleRename(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setIsSavingGroup(true);
    try {
      await apiRequest("/groups/me", {
        method: "PATCH",
        token,
        body: { name: groupNameInput, emoji: groupEmojiInput },
      });
      setIsRenaming(false);
      showToast("Grupo atualizado");
      await Promise.all([load(), reloadMyGroups()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível salvar o grupo");
    } finally {
      setIsSavingGroup(false);
    }
  }

  async function handleLeaveGroup() {
    const otherGroups = myGroups.length > 1;
    const confirmed = await confirm({
      title: `Sair de ${groupLabel(group?.group)}?`,
      body: otherGroups
        ? "Seus outros grupos continuam como estão. Nada deste grupo é apagado; quem fica nele continua vendo tudo."
        : "Você continua usando o app individualmente e pode criar ou entrar em outro grupo depois.",
      confirmLabel: "Sair do grupo",
    });
    if (!confirmed) return;

    setError(null);
    setIsLeaving(true);
    try {
      await apiRequest("/groups/leave", { method: "POST", token });
      await refreshUser();
      // Com outros grupos, o app abre o grupo padrão; sem nenhum, a tela
      // de criar ou entrar num grupo (ProtectedRoute leva pra lá).
      navigate("/dashboard");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível desvincular a conta");
      setIsLeaving(false);
    }
  }

  async function handleDeleteAccount() {
    const confirmed = await confirm({
      title: "Excluir sua conta de vez?",
      body: "Seu login, sua conta pessoal e tudo o que foi lançado nela são apagados agora e não dá pra recuperar. O que é do grupo continua com quem ficar nele.",
      confirmLabel: "Excluir conta",
      tone: "danger",
    });
    if (!confirmed) return;

    setError(null);
    setIsDeletingAccount(true);
    try {
      await deleteAccount();
      navigate("/login");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível excluir a conta");
      setIsDeletingAccount(false);
    }
  }

  async function handleRevokeSessions() {
    const confirmed = await confirm({
      title: "Sair de todos os dispositivos?",
      body: "Qualquer outra sessão aberta (celular, outro navegador) é desconectada, e você também sai daqui.",
      confirmLabel: "Sair de tudo",
    });
    if (!confirmed) return;

    setError(null);
    setIsRevokingSessions(true);
    try {
      await revokeAllSessions();
      navigate("/login");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível encerrar as outras sessões");
      setIsRevokingSessions(false);
    }
  }

  // A rota do código de vínculo não liga pro canal (é só "um código ligado a
  // este usuário e grupo", usado pelo bot/webhook que o receber primeiro) --
  // Telegram e WhatsApp fazem exatamente a mesma chamada, só mostrada no card
  // de cada um, com o próprio carregando.
  async function generateLinkCode(): Promise<string> {
    const res = await apiRequest<{ code: string }>("/assistant/telegram/link-code", { method: "POST", token });
    return res.code;
  }

  async function handleGenerateTelegramCode() {
    setError(null);
    setIsGeneratingCode(true);
    try {
      setTelegramCode(await generateLinkCode());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível gerar o código");
    } finally {
      setIsGeneratingCode(false);
    }
  }

  async function handleGenerateWhatsappCode() {
    setError(null);
    setIsGeneratingWhatsappCode(true);
    try {
      setWhatsappCode(await generateLinkCode());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível gerar o código");
    } finally {
      setIsGeneratingWhatsappCode(false);
    }
  }

  if (!group) {
    return (
      <AppLayout>
        <p className="loading-page">Carregando...</p>
      </AppLayout>
    );
  }

  function sectionBody(id: SectionId, group: GroupResponse) {
    switch (id) {
      case "convite":
        return (
          <>
            <div className="card">
              {isRenaming ? (
                <form onSubmit={handleRename} className="group-rename-form">
                  <div className="field">
                    <label htmlFor="group-rename-name">Nome do grupo</label>
                    <input
                      id="group-rename-name"
                      value={groupNameInput}
                      onChange={(e) => setGroupNameInput(e.target.value)}
                      placeholder={DEFAULT_GROUP_NAME}
                      maxLength={40}
                      autoFocus
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="group-rename-emoji">Ícone (emoji)</label>
                    <input
                      id="group-rename-emoji"
                      value={groupEmojiInput}
                      onChange={(e) => setGroupEmojiInput(e.target.value)}
                      placeholder={DEFAULT_GROUP_EMOJI}
                      maxLength={8}
                    />
                  </div>
                  <div className="group-rename-actions">
                    <button type="submit" className="btn btn-primary" disabled={isSavingGroup}>
                      {isSavingGroup ? "Salvando..." : "Salvar"}
                    </button>
                    <button type="button" className="btn btn-ghost" onClick={() => setIsRenaming(false)}>
                      Cancelar
                    </button>
                  </div>
                </form>
              ) : (
                <div className="group-card-head">
                  <p className="card-title">
                    {group.group.emoji || DEFAULT_GROUP_EMOJI} {groupLabel(group.group)}
                  </p>
                  <button type="button" className="btn-icon" title="Renomear grupo" onClick={startRename}>
                    <Icon name="pencil" />
                  </button>
                </div>
              )}
              {myGroups.length > 1 && (
                <p className="card-subtitle">
                  Você está em {myGroups.length} grupos. Quem está aqui não vê os outros; troque pelo nome do grupo no topo.
                </p>
              )}
              <ul className="member-list">
                {[...group.members]
                  .sort((a, b) => (a.id === user?.id ? -1 : b.id === user?.id ? 1 : a.id.localeCompare(b.id)))
                  .map((member, index) => (
                    <li key={member.id} className="member-row">
                      <span
                        className="identity-avatar"
                        style={{
                          ["--identity-avatar-color" as string]: personColor(index),
                          ["--identity-avatar-bg" as string]: personTint(personColor(index)),
                        }}
                      >
                        {member.displayName.charAt(0).toUpperCase()}
                      </span>
                      {member.id === user?.id ? "Você" : member.displayName}
                      {member.id !== user?.id && (
                        <button
                          type="button"
                          className="btn-icon"
                          style={{ marginLeft: "auto" }}
                          title={`Remover ${member.displayName} do grupo`}
                          disabled={removingMemberId === member.id}
                          onClick={() => handleRemoveMember(member.id, member.displayName)}
                        >
                          <Icon name="trash" />
                        </button>
                      )}
                    </li>
                  ))}
              </ul>
              {group.pendingInviteToken ? (
                <div className="invite-link-row" style={{ marginTop: "1rem" }}>
                  <input
                    readOnly
                    value={`${window.location.origin}/invite/${group.pendingInviteToken}`}
                    onFocus={(e) => e.target.select()}
                  />
                  <button type="button" className="btn btn-outline" onClick={copyInvite}>
                    {copied ? "Copiado!" : "Copiar convite"}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{ marginTop: "1rem" }}
                  onClick={handleNewInvite}
                  disabled={isInviting}
                >
                  {isInviting ? "Gerando..." : "Gerar link de convite"}
                </button>
              )}
            </div>
            <button type="button" className="btn btn-ghost danger-text" onClick={handleLeaveGroup} disabled={isLeaving}>
              {isLeaving ? "Saindo..." : `Sair do grupo ${groupLabel(group.group)}`}
            </button>
          </>
        );
      case "categorias":
        return (
          <div className="card conta-categorias">
            {modules.sheet && <p className="card-subtitle">Cada categoria pode ter subcategorias, como Casa › Água.</p>}
            {categories && withSubcategories(categories).map((category) => (
              <div key={category.id}>
              <div className="category-budget-row" style={category.parentId ? { paddingLeft: "1.75rem" } : undefined}>
                {editingCategoryId === category.id ? (
                  <>
                    <input
                      className="category-budget-input"
                      style={{ flex: 1 }}
                      value={editCategoryName}
                      onChange={(e) => setEditCategoryName(e.target.value)}
                      aria-label="Nome da categoria"
                    />
                    <button
                      type="button"
                      className="btn-icon"
                      title="Salvar"
                      disabled={categoryActionId === category.id}
                      onClick={() => handleSaveCategoryEdit(category.id)}
                    >
                      ✓
                    </button>
                    <button
                      type="button"
                      className="btn-icon"
                      title="Cancelar"
                      onClick={() => setEditingCategoryId(null)}
                    >
                      ×
                    </button>
                  </>
                ) : (
                  <>
                    <CategoryIcon categoryId={category.id} name={category.name} emoji={category.emoji} />
                    <div className="category-budget-info">
                      <span className="category-budget-name">
                        {category.parentId ? `› ${category.name}` : category.name}
                        {categoryTypeOf(category) === "income" && (
                          <span className="badge" style={{ marginLeft: "0.4rem" }}>
                            receita
                          </span>
                        )}
                      </span>
                    </div>
                    {modules.sheet && !category.parentId && (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => {
                          setAddingSubFor((current) => (current === category.id ? null : category.id));
                          setSubName("");
                        }}
                      >
                        {addingSubFor === category.id ? "Cancelar" : "+ Sub"}
                      </button>
                    )}
                    {!category.isDefault && (
                      <>
                        <button
                          type="button"
                          className="btn-icon"
                          title="Editar"
                          onClick={() => startEditCategory(category)}
                        >
                          <Icon name="pencil" />
                        </button>
                        <button
                          type="button"
                          className="btn-icon"
                          title="Excluir"
                          disabled={categoryActionId === category.id}
                          onClick={() => handleDeleteCategory(category.id)}
                        >
                          <Icon name="trash" />
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
              {addingSubFor === category.id && (
                <div className="inline-add-row" style={{ paddingLeft: "1.75rem" }}>
                  <input
                    placeholder={`Nova em ${category.name}, ex.: Hipoteca`}
                    aria-label={`Nova subcategoria em ${category.name}`}
                    value={subName}
                    onChange={(e) => setSubName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleAddSubcategory(category.id);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={categoryActionId === category.id || !subName.trim()}
                    onClick={() => handleAddSubcategory(category.id)}
                  >
                    Adicionar
                  </button>
                </div>
              )}
              </div>
            ))}
          </div>
        );
      case "extrato":
        return (
          <>
            <div className="card">
              <p className="card-title">Trazer gastos do banco</p>
              <div className="connect-actions">
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setIsImportOpen(true)}>
                  <Icon name="upload" />
                  Importar extrato
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setIsImportOpen(true)}
                >
                  <Icon name="bank" />
                  Conectar conta
                  {!bankReady && <span className="pill-soon">Em breve</span>}
                </button>
              </div>
            </div>
            <ImportRulesCard categories={categories ?? []} reloadKey={importsDone} />
          </>
        );
      case "avisos":
        return <PushSettingsCard />;
      case "assistente":
        return (
          <>
            <div className="card">
              <p className="card-title">WhatsApp</p>
              <p className="card-subtitle">Em teste. Gere o código e mande pro nosso número no WhatsApp.</p>
              {whatsappCode && <p className="conta-codigo">{whatsappCode}</p>}
              <button type="button" className="btn btn-outline" onClick={handleGenerateWhatsappCode} disabled={isGeneratingWhatsappCode}>
                {isGeneratingWhatsappCode ? "Gerando..." : whatsappCode ? "Gerar novo código" : "Gerar código"}
              </button>
            </div>
            <div className="card">
              <p className="card-title">Telegram</p>
              <p className="card-subtitle">Lance e pergunte pelo Telegram. Gere o código e mande pro bot.</p>
              {telegramCode && <p className="conta-codigo">{telegramCode}</p>}
              <button type="button" className="btn btn-outline" onClick={handleGenerateTelegramCode} disabled={isGeneratingCode}>
                {isGeneratingCode ? "Gerando..." : telegramCode ? "Gerar novo código" : "Gerar código"}
              </button>
            </div>
          </>
        );
      case "funcoes":
        return (
          <div className="card">
            <p className="card-subtitle">O que você desligar sai do menu e do Painel.</p>
            <ul className="module-list">
              {MODULE_KEYS.map((key) => (
                <li key={key} className="module-row">
                  <span className="module-row-text">
                    <strong id={`modulo-${key}`}>{MODULE_INFO[key].label}</strong>
                    <small>{MODULE_INFO[key].hint}</small>
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={modules[key]}
                    aria-labelledby={`modulo-${key}`}
                    className={`pref-switch${modules[key] ? " is-on" : ""}`}
                    onClick={() => void handleToggleModule(key)}
                  >
                    <span className="pref-switch-knob" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="link-button" onClick={reopenOnboarding}>
              Refazer as perguntas do começo
            </button>
          </div>
        );
      case "aparencia":
        return (
          <div className="card">
            <p className="card-subtitle">Automático segue o tema do celular ou do computador.</p>
            <div className="segmented" role="group" aria-label="Tema">
              {(
                [
                  ["system", "Automático"],
                  ["light", "Claro"],
                  ["dark", "Escuro"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`segmented-option${themeMode === value ? " active" : ""}`}
                  aria-pressed={themeMode === value}
                  onClick={() => setThemeMode(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        );
      case "seguranca":
        return (
          <>
            <div className="card">
              <p className="card-title">Outros aparelhos</p>
              <p className="card-subtitle">Desconecta qualquer outro celular ou navegador onde sua conta esteja aberta.</p>
              <button type="button" className="btn btn-outline" onClick={handleRevokeSessions} disabled={isRevokingSessions}>
                {isRevokingSessions ? "Encerrando sessões..." : "Sair de todos os dispositivos"}
              </button>
            </div>
            <div className="card danger-zone">
              <p className="card-title">Excluir conta</p>
              <p className="card-subtitle">
                Apaga seu login e seus dados pra sempre. Se você for o último do grupo, o grupo some junto.{" "}
                <Link to="/privacidade">Saiba mais</Link>.
              </p>
              <div className="field">
                <label htmlFor="delete-account-confirm">Digite EXCLUIR para confirmar</label>
                <input
                  id="delete-account-confirm"
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  autoComplete="off"
                />
              </div>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleDeleteAccount}
                disabled={isDeletingAccount || deleteConfirmText.trim().toUpperCase() !== "EXCLUIR"}
              >
                {isDeletingAccount ? "Excluindo..." : "Excluir minha conta"}
              </button>
            </div>
          </>
        );
    }
  }

  const hintOf: Record<SectionId, string> = {
    convite: `${groupLabel(group.group)}, ${group.members.length} ${group.members.length === 1 ? "pessoa" : "pessoas"}`,
    categorias: categories ? `${categories.length} categorias` : "",
    extrato: "Importar e lembrar os nomes",
    avisos: "Contas perto de vencer",
    assistente: "WhatsApp e Telegram",
    funcoes: `${MODULE_KEYS.filter((key) => modules[key]).length} de ${MODULE_KEYS.length} ligadas`,
    aparencia: { system: "Automático", light: "Claro", dark: "Escuro" }[themeMode],
    seguranca: "Sair de tudo ou excluir a conta",
  };

  const menu = (
    <nav className="ui-stack conta-menu" aria-label="Conta e grupo">
      <div className="conta-eu">
        <span className="identity-avatar" aria-hidden="true">
          {(user?.displayName ?? "?").charAt(0).toUpperCase()}
        </span>
        <span className="ui-row-text">
          <strong>{user?.displayName}</strong>
          <small>{user?.email}</small>
        </span>
      </div>
      {(["grupo", "app", "conta"] as const).map((block) => (
        <ul key={block} className="card ui-rows">
          {SECTIONS.filter((section) => section.block === block).map((section) => (
            <li key={section.id}>
              <Link
                to={`#${section.id}`}
                className={`ui-row${open === section.id ? " is-active" : ""}`}
                aria-current={open === section.id ? "true" : undefined}
                replace={isDesktop}
              >
                <span className="ui-chip-icon" aria-hidden="true">
                  <Icon name={section.icon} />
                </span>
                <span className="ui-row-text">
                  <strong>{section.title}</strong>
                  {hintOf[section.id] && <small>{hintOf[section.id]}</small>}
                </span>
                <Icon name="chevron" className="icon is-right" />
              </Link>
            </li>
          ))}
          {block === "conta" && user?.billingEnabled && (
            <li>
              <Link to="/plano" className="ui-row">
                <span className="ui-chip-icon" aria-hidden="true">
                  <Icon name="card" />
                </span>
                <span className="ui-row-text">
                  <strong>Plano</strong>
                  <small>Grátis ou Premium</small>
                </span>
                <Icon name="chevron" className="icon is-right" />
              </Link>
            </li>
          )}
          {block === "conta" && (
            <li>
              <button type="button" className="ui-row" onClick={logout}>
                <span className="ui-chip-icon" aria-hidden="true">
                  <Icon name="logout" />
                </span>
                <span className="ui-row-text">
                  <strong>Sair da conta</strong>
                </span>
              </button>
            </li>
          )}
        </ul>
      ))}
        <p className="app-version-footer">
          PAR. v{__APP_VERSION__} · <Link to="/termos">Termos</Link> · <Link to="/privacidade">Privacidade</Link>
        </p>
    </nav>
  );

  const section = SECTIONS.find((item) => item.id === open);
  const panel = section && (
    <div className="ui-stack conta-painel">
      {!isDesktop && (
        <Link to="/account" className="fatura-back" replace>
          <Icon name="chevron" /> Conta e grupo
        </Link>
      )}
      {isDesktop ? <h2>{section.title}</h2> : <h1 className="tela-titulo">{section.title}</h1>}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {sectionBody(section.id, group)}
    </div>
  );

  return (
    <AppLayout wide>
      {isDesktop ? (
        <div className="page-stack ui-stack tela-pc account-page">
          <header className="painel-pc-head">
            <h1>Conta e grupo</h1>
          </header>
          <div className="conta-pc">
            {menu}
            {panel}
          </div>
        </div>
      ) : (
        <div className="page-stack ui-stack account-page">
          {panel ?? (
            <>
              <h1 className="tela-titulo">Conta e grupo</h1>
              {menu}
            </>
          )}
        </div>
      )}
      {isImportOpen && (
          <ImportStatementModal
            onClose={() => setIsImportOpen(false)}
            onImported={() => {
              setImportsDone((n) => n + 1);
              void load();
            }}
          />
        )}
    </AppLayout>
  );
}

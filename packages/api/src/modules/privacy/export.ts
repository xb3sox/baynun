/**
 * Workspace data export (issue #76, docs/data-map.md §3): one JSON file of
 * the workspace's data for its owners.
 *
 * Every section names its columns (an allowlist): secrets, tokens, hashes,
 * storage keys and embedding vectors never ride the file, and a column added
 * later is not exported until it is listed here. Tables that only hold
 * secrets (API keys, webhook endpoints, channel connections, the email
 * inbox token, the secrets vault) are not read at all. Every read is
 * workspace-scoped and runs in one read-only snapshot. Sections are capped;
 * a capped section is declared in `truncated`, never dropped silently.
 */
import { and, desc, eq, inArray } from "@workspace/db";
import {
  agent,
  agentVersion,
  aiCostEvent,
  appointmentRequest,
  auditEvent,
  channelOptOut,
  contact,
  contactField,
  contactMemory,
  contactNote,
  contactSegment,
  conversation,
  conversationAnalysis,
  dataSource,
  helpdeskConnection,
  helpdeskTicket,
  invitation,
  lead,
  member,
  message,
  messageAttachment,
  messageFeedback,
  messageTranslation,
  mission,
  missionContact,
  notification,
  organization,
  unresolvedInquiry,
  user,
  whatsappCampaign,
  whatsappCampaignRecipient,
  whatsappOptOut,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

export const WORKSPACE_EXPORT_FORMAT = "baynun-workspace-export-v1";

/** Row caps per section (newest rows first). */
export const WORKSPACE_EXPORT_LIMITS = {
  members: 1000,
  invitations: 1000,
  agents: 500,
  agentVersions: 500,
  knowledgeSources: 5000,
  contacts: 5000,
  contactFields: 500,
  contactNotes: 10_000,
  contactMemory: 10_000,
  contactSegments: 1000,
  conversations: 1000,
  messages: 10_000,
  messageTranslations: 10_000,
  conversationAnalyses: 1000,
  attachments: 5000,
  feedback: 5000,
  helpdeskTickets: 1000,
  missions: 500,
  missionContacts: 10_000,
  campaigns: 500,
  campaignRecipients: 10_000,
  leads: 5000,
  appointments: 5000,
  whatsappOptOuts: 5000,
  channelOptOuts: 5000,
  unansweredQuestions: 2000,
  notifications: 2000,
  usage: 1000,
  auditEvents: 500,
} as const;

export type WorkspaceExportSection = keyof typeof WORKSPACE_EXPORT_LIMITS;

export type WorkspaceExportLimits = Record<WorkspaceExportSection, number>;

export interface BuildWorkspaceExportOptions {
  /** Overrides for the section caps (tests). */
  limits?: Partial<WorkspaceExportLimits>;
}

type ReadTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Reads one row past the cap, so a full section is told from a cut one. */
function capped<T>(
  rows: T[],
  limit: number,
): { rows: T[]; truncated: boolean } {
  return rows.length > limit
    ? { rows: rows.slice(0, limit), truncated: true }
    : { rows, truncated: false };
}

async function readSections(
  tx: ReadTx,
  workspaceId: string,
  limits: WorkspaceExportLimits,
) {
  const [workspace] = await tx
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      logo: organization.logo,
      createdAt: organization.createdAt,
      timeZone: organization.timeZone,
      requireTwoFactor: organization.requireTwoFactor,
      conversationRetentionDays: organization.conversationRetentionDays,
    })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  if (!workspace) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.notFound",
    });
  }

  const members = capped(
    await tx
      .select({
        userId: member.userId,
        name: user.name,
        email: user.email,
        role: member.role,
        createdAt: member.createdAt,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, workspaceId))
      .orderBy(desc(member.createdAt), desc(member.id))
      .limit(limits.members + 1),
    limits.members,
  );

  // No id: an invitation's id is the key in its accept link.
  const invitations = capped(
    await tx
      .select({
        email: invitation.email,
        role: invitation.role,
        status: invitation.status,
        inviterId: invitation.inviterId,
        expiresAt: invitation.expiresAt,
        createdAt: invitation.createdAt,
      })
      .from(invitation)
      .where(eq(invitation.organizationId, workspaceId))
      .orderBy(desc(invitation.createdAt), desc(invitation.id))
      .limit(limits.invitations + 1),
    limits.invitations,
  );

  const agents = capped(
    await tx
      .select({
        id: agent.id,
        name: agent.name,
        slug: agent.slug,
        description: agent.description,
        status: agent.status,
        currentReleaseId: agent.currentReleaseId,
        branding: agent.branding,
        suggestedPrompts: agent.suggestedPrompts,
        businessHours: agent.businessHours,
        promptVariables: agent.promptVariables,
        preChatForm: agent.preChatForm,
        visionEnabled: agent.visionEnabled,
        createdAt: agent.createdAt,
        updatedAt: agent.updatedAt,
      })
      .from(agent)
      .where(eq(agent.workspaceId, workspaceId))
      .orderBy(desc(agent.createdAt), desc(agent.id))
      .limit(limits.agents + 1),
    limits.agents,
  );

  const agentVersions = capped(
    await tx
      .select({
        id: agentVersion.id,
        agentId: agentVersion.agentId,
        versionNumber: agentVersion.versionNumber,
        systemPrompt: agentVersion.systemPrompt,
        modelProvider: agentVersion.modelProvider,
        modelName: agentVersion.modelName,
        temperature: agentVersion.temperature,
        maxTokens: agentVersion.maxTokens,
        refusalPhrase: agentVersion.refusalPhrase,
        replyStyle: agentVersion.replyStyle,
        createdBy: agentVersion.createdBy,
        createdAt: agentVersion.createdAt,
      })
      .from(agentVersion)
      .innerJoin(agent, eq(agent.id, agentVersion.agentId))
      .where(eq(agent.workspaceId, workspaceId))
      .orderBy(desc(agentVersion.createdAt), desc(agentVersion.id))
      .limit(limits.agentVersions + 1),
    limits.agentVersions,
  );

  // Metadata only: chunk text and vectors are derived from the customer's
  // own uploads and pages, and the stored object key is internal.
  const knowledgeSources = capped(
    await tx
      .select({
        id: dataSource.id,
        agentId: dataSource.agentId,
        type: dataSource.type,
        name: dataSource.name,
        status: dataSource.status,
        totalTokens: dataSource.totalTokens,
        totalChunks: dataSource.totalChunks,
        syncSchedule: dataSource.syncSchedule,
        lastSyncedAt: dataSource.lastSyncedAt,
        createdAt: dataSource.createdAt,
        updatedAt: dataSource.updatedAt,
      })
      .from(dataSource)
      .where(eq(dataSource.workspaceId, workspaceId))
      .orderBy(desc(dataSource.createdAt), desc(dataSource.id))
      .limit(limits.knowledgeSources + 1),
    limits.knowledgeSources,
  );

  const contacts = capped(
    await tx
      .select({
        id: contact.id,
        name: contact.name,
        phone: contact.phone,
        email: contact.email,
        visitorId: contact.visitorId,
        channel: contact.channel,
        emailTrusted: contact.emailTrusted,
        externalId: contact.externalId,
        customFields: contact.customFields,
        createdAt: contact.createdAt,
        updatedAt: contact.updatedAt,
      })
      .from(contact)
      .where(eq(contact.workspaceId, workspaceId))
      .orderBy(desc(contact.createdAt), desc(contact.id))
      .limit(limits.contacts + 1),
    limits.contacts,
  );

  // Custom-field definitions (issue #480), so `contacts[].customFields`
  // can be read by label and type.
  const contactFields = capped(
    await tx
      .select({
        id: contactField.id,
        key: contactField.key,
        label: contactField.label,
        type: contactField.type,
        options: contactField.options,
        position: contactField.position,
        createdAt: contactField.createdAt,
        updatedAt: contactField.updatedAt,
      })
      .from(contactField)
      .where(eq(contactField.workspaceId, workspaceId))
      .orderBy(desc(contactField.createdAt), desc(contactField.id))
      .limit(limits.contactFields + 1),
    limits.contactFields,
  );

  const contactNotes = capped(
    await tx
      .select({
        id: contactNote.id,
        contactId: contactNote.contactId,
        authorUserId: contactNote.authorUserId,
        body: contactNote.body,
        createdAt: contactNote.createdAt,
      })
      .from(contactNote)
      .where(eq(contactNote.workspaceId, workspaceId))
      .orderBy(desc(contactNote.createdAt), desc(contactNote.id))
      .limit(limits.contactNotes + 1),
    limits.contactNotes,
  );

  // Per-contact memory (issue #603): model output about a person.
  const contactMemoryRows = capped(
    await tx
      .select({
        id: contactMemory.id,
        contactId: contactMemory.contactId,
        conversationId: contactMemory.conversationId,
        happened: contactMemory.happened,
        why: contactMemory.why,
        nextStep: contactMemory.nextStep,
        createdAt: contactMemory.createdAt,
        updatedAt: contactMemory.updatedAt,
      })
      .from(contactMemory)
      .where(eq(contactMemory.workspaceId, workspaceId))
      .orderBy(desc(contactMemory.updatedAt), desc(contactMemory.id))
      .limit(limits.contactMemory + 1),
    limits.contactMemory,
  );

  const contactSegments = capped(
    await tx
      .select({
        id: contactSegment.id,
        name: contactSegment.name,
        filter: contactSegment.filter,
        createdByUserId: contactSegment.createdByUserId,
        createdAt: contactSegment.createdAt,
        updatedAt: contactSegment.updatedAt,
      })
      .from(contactSegment)
      .where(eq(contactSegment.workspaceId, workspaceId))
      .orderBy(desc(contactSegment.createdAt), desc(contactSegment.id))
      .limit(limits.contactSegments + 1),
    limits.contactSegments,
  );

  const conversations = capped(
    await tx
      .select({
        id: conversation.id,
        agentId: conversation.agentId,
        contactId: conversation.contactId,
        visitorId: conversation.visitorId,
        channel: conversation.channel,
        status: conversation.status,
        handlingMode: conversation.handlingMode,
        priority: conversation.priority,
        assignedUserId: conversation.assignedUserId,
        leadCaptured: conversation.leadCaptured,
        title: conversation.title,
        escalatedTo: conversation.escalatedTo,
        escalationReason: conversation.escalationReason,
        aiSummary: conversation.aiSummary,
        csatRating: conversation.csatRating,
        csatAt: conversation.csatAt,
        lastMessageAt: conversation.lastMessageAt,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
      })
      .from(conversation)
      .where(eq(conversation.workspaceId, workspaceId))
      .orderBy(desc(conversation.lastMessageAt), desc(conversation.id))
      .limit(limits.conversations + 1),
    limits.conversations,
  );
  const conversationIds = conversations.rows.map((row) => row.id);

  // Messages and attachments of the exported conversations only, so the
  // file stays self-consistent when conversations are capped.
  const messages = capped(
    conversationIds.length === 0
      ? []
      : await tx
          .select({
            id: message.id,
            conversationId: message.conversationId,
            senderType: message.senderType,
            senderRef: message.senderRef,
            content: message.content,
            deliveryStatus: message.deliveryStatus,
            isRefusal: message.isRefusal,
            createdAt: message.createdAt,
          })
          .from(message)
          .innerJoin(conversation, eq(conversation.id, message.conversationId))
          .where(
            and(
              eq(conversation.workspaceId, workspaceId),
              inArray(message.conversationId, conversationIds),
            ),
          )
          .orderBy(desc(message.createdAt), desc(message.id))
          .limit(limits.messages + 1),
    limits.messages,
  );

  // File metadata only: the files themselves stay in storage.
  const attachments = capped(
    conversationIds.length === 0
      ? []
      : await tx
          .select({
            id: messageAttachment.id,
            conversationId: messageAttachment.conversationId,
            messageId: messageAttachment.messageId,
            filename: messageAttachment.filename,
            mimeType: messageAttachment.mimeType,
            sizeBytes: messageAttachment.sizeBytes,
            visionSummary: messageAttachment.visionSummary,
            createdAt: messageAttachment.createdAt,
          })
          .from(messageAttachment)
          .where(
            and(
              eq(messageAttachment.workspaceId, workspaceId),
              inArray(messageAttachment.conversationId, conversationIds),
            ),
          )
          .orderBy(
            desc(messageAttachment.createdAt),
            desc(messageAttachment.id),
          )
          .limit(limits.attachments + 1),
    limits.attachments,
  );

  // Inbox auto-translate (#516): translated message text of the exported
  // conversations.
  const messageTranslations = capped(
    conversationIds.length === 0
      ? []
      : await tx
          .select({
            id: messageTranslation.id,
            conversationId: messageTranslation.conversationId,
            messageId: messageTranslation.messageId,
            language: messageTranslation.language,
            messageLanguage: messageTranslation.messageLanguage,
            content: messageTranslation.content,
            isOriginal: messageTranslation.isOriginal,
            model: messageTranslation.model,
            createdAt: messageTranslation.createdAt,
          })
          .from(messageTranslation)
          .where(
            and(
              eq(messageTranslation.workspaceId, workspaceId),
              inArray(messageTranslation.conversationId, conversationIds),
            ),
          )
          .orderBy(
            desc(messageTranslation.createdAt),
            desc(messageTranslation.id),
          )
          .limit(limits.messageTranslations + 1),
    limits.messageTranslations,
  );

  // What the model concluded about each exported conversation (#500, #607);
  // the worker's claim lease and retry counters stay out.
  const conversationAnalyses = capped(
    conversationIds.length === 0
      ? []
      : await tx
          .select({
            conversationId: conversationAnalysis.conversationId,
            sentiment: conversationAnalysis.sentiment,
            intent: conversationAnalysis.intent,
            topic: conversationAnalysis.topic,
            needsFollowUp: conversationAnalysis.needsFollowUp,
            outcome: conversationAnalysis.outcome,
            fields: conversationAnalysis.fields,
            model: conversationAnalysis.model,
            analyzedAt: conversationAnalysis.analyzedAt,
            createdAt: conversationAnalysis.createdAt,
            updatedAt: conversationAnalysis.updatedAt,
          })
          .from(conversationAnalysis)
          .where(
            and(
              eq(conversationAnalysis.workspaceId, workspaceId),
              inArray(conversationAnalysis.conversationId, conversationIds),
            ),
          )
          .orderBy(
            desc(conversationAnalysis.createdAt),
            desc(conversationAnalysis.conversationId),
          )
          .limit(limits.conversationAnalyses + 1),
    limits.conversationAnalyses,
  );

  // Helpdesk handoffs (#524): which ticket a conversation became. The
  // connection's credentials are never read.
  const helpdeskTickets = capped(
    await tx
      .select({
        id: helpdeskTicket.id,
        conversationId: helpdeskTicket.conversationId,
        provider: helpdeskConnection.provider,
        externalTicketId: helpdeskTicket.externalTicketId,
        createdAt: helpdeskTicket.createdAt,
        updatedAt: helpdeskTicket.updatedAt,
      })
      .from(helpdeskTicket)
      .innerJoin(
        helpdeskConnection,
        eq(helpdeskConnection.id, helpdeskTicket.connectionId),
      )
      .where(
        and(
          eq(helpdeskTicket.workspaceId, workspaceId),
          eq(helpdeskConnection.workspaceId, workspaceId),
        ),
      )
      .orderBy(desc(helpdeskTicket.createdAt), desc(helpdeskTicket.id))
      .limit(limits.helpdeskTickets + 1),
    limits.helpdeskTickets,
  );

  // Outbound missions (#533, #648) and who they reached.
  const missions = capped(
    await tx
      .select({
        id: mission.id,
        name: mission.name,
        goal: mission.goal,
        channel: mission.channel,
        templateName: mission.templateName,
        templateLanguage: mission.templateLanguage,
        openingText: mission.openingText,
        parameters: mission.parameters,
        segmentId: mission.segmentId,
        maxAttempts: mission.maxAttempts,
        followUpAfterHours: mission.followUpAfterHours,
        approval: mission.approval,
        status: mission.status,
        statusReason: mission.statusReason,
        startedAt: mission.startedAt,
        completedAt: mission.completedAt,
        contactCount: mission.contactCount,
        createdBy: mission.createdBy,
        createdAt: mission.createdAt,
        updatedAt: mission.updatedAt,
      })
      .from(mission)
      .where(eq(mission.workspaceId, workspaceId))
      .orderBy(desc(mission.createdAt), desc(mission.id))
      .limit(limits.missions + 1),
    limits.missions,
  );

  const missionContacts = capped(
    await tx
      .select({
        id: missionContact.id,
        missionId: missionContact.missionId,
        contactId: missionContact.contactId,
        conversationId: missionContact.conversationId,
        status: missionContact.status,
        statusReason: missionContact.statusReason,
        attempts: missionContact.attempts,
        draftKind: missionContact.draftKind,
        draftText: missionContact.draftText,
        draftApproved: missionContact.draftApproved,
        lastSentAt: missionContact.lastSentAt,
        completedAt: missionContact.completedAt,
        createdAt: missionContact.createdAt,
        updatedAt: missionContact.updatedAt,
      })
      .from(missionContact)
      .where(eq(missionContact.workspaceId, workspaceId))
      .orderBy(desc(missionContact.createdAt), desc(missionContact.id))
      .limit(limits.missionContacts + 1),
    limits.missionContacts,
  );

  // WhatsApp template campaigns (#558) and their recipients.
  const campaigns = capped(
    await tx
      .select({
        id: whatsappCampaign.id,
        name: whatsappCampaign.name,
        templateName: whatsappCampaign.templateName,
        templateLanguage: whatsappCampaign.templateLanguage,
        parameters: whatsappCampaign.parameters,
        segmentId: whatsappCampaign.segmentId,
        status: whatsappCampaign.status,
        scheduledAt: whatsappCampaign.scheduledAt,
        startedAt: whatsappCampaign.startedAt,
        completedAt: whatsappCampaign.completedAt,
        statusReason: whatsappCampaign.statusReason,
        recipientCount: whatsappCampaign.recipientCount,
        createdBy: whatsappCampaign.createdBy,
        createdAt: whatsappCampaign.createdAt,
        updatedAt: whatsappCampaign.updatedAt,
      })
      .from(whatsappCampaign)
      .where(eq(whatsappCampaign.workspaceId, workspaceId))
      .orderBy(desc(whatsappCampaign.createdAt), desc(whatsappCampaign.id))
      .limit(limits.campaigns + 1),
    limits.campaigns,
  );

  const campaignRecipients = capped(
    await tx
      .select({
        id: whatsappCampaignRecipient.id,
        campaignId: whatsappCampaignRecipient.campaignId,
        contactId: whatsappCampaignRecipient.contactId,
        status: whatsappCampaignRecipient.status,
        skipReason: whatsappCampaignRecipient.skipReason,
        messageId: whatsappCampaignRecipient.messageId,
        queuedAt: whatsappCampaignRecipient.queuedAt,
        repliedAt: whatsappCampaignRecipient.repliedAt,
        createdAt: whatsappCampaignRecipient.createdAt,
      })
      .from(whatsappCampaignRecipient)
      .where(eq(whatsappCampaignRecipient.workspaceId, workspaceId))
      .orderBy(
        desc(whatsappCampaignRecipient.createdAt),
        desc(whatsappCampaignRecipient.id),
      )
      .limit(limits.campaignRecipients + 1),
    limits.campaignRecipients,
  );

  const feedback = capped(
    await tx
      .select({
        id: messageFeedback.id,
        conversationId: messageFeedback.conversationId,
        messageId: messageFeedback.messageId,
        rating: messageFeedback.rating,
        comment: messageFeedback.comment,
        createdAt: messageFeedback.createdAt,
      })
      .from(messageFeedback)
      .where(eq(messageFeedback.workspaceId, workspaceId))
      .orderBy(desc(messageFeedback.createdAt), desc(messageFeedback.id))
      .limit(limits.feedback + 1),
    limits.feedback,
  );

  const leads = capped(
    await tx
      .select({
        id: lead.id,
        agentId: lead.agentId,
        conversationId: lead.conversationId,
        contactId: lead.contactId,
        visitorId: lead.visitorId,
        name: lead.name,
        email: lead.email,
        phone: lead.phone,
        company: lead.company,
        status: lead.status,
        interest: lead.interest,
        notes: lead.notes,
        source: lead.source,
        assignedUserId: lead.assignedUserId,
        metadata: lead.metadata,
        createdAt: lead.createdAt,
        updatedAt: lead.updatedAt,
      })
      .from(lead)
      .where(eq(lead.workspaceId, workspaceId))
      .orderBy(desc(lead.createdAt), desc(lead.id))
      .limit(limits.leads + 1),
    limits.leads,
  );

  const appointments = capped(
    await tx
      .select({
        id: appointmentRequest.id,
        agentId: appointmentRequest.agentId,
        conversationId: appointmentRequest.conversationId,
        contactId: appointmentRequest.contactId,
        service: appointmentRequest.service,
        requestedAt: appointmentRequest.requestedAt,
        requestedTimeText: appointmentRequest.requestedTimeText,
        timezone: appointmentRequest.timezone,
        notes: appointmentRequest.notes,
        status: appointmentRequest.status,
        confirmedAt: appointmentRequest.confirmedAt,
        staffUserId: appointmentRequest.staffUserId,
        createdAt: appointmentRequest.createdAt,
        updatedAt: appointmentRequest.updatedAt,
      })
      .from(appointmentRequest)
      .where(eq(appointmentRequest.workspaceId, workspaceId))
      .orderBy(desc(appointmentRequest.createdAt), desc(appointmentRequest.id))
      .limit(limits.appointments + 1),
    limits.appointments,
  );

  const whatsappOptOuts = capped(
    await tx
      .select({
        id: whatsappOptOut.id,
        connectionId: whatsappOptOut.connectionId,
        contactId: whatsappOptOut.contactId,
        optedOut: whatsappOptOut.optedOut,
        keyword: whatsappOptOut.keyword,
        eventAt: whatsappOptOut.eventAt,
        createdAt: whatsappOptOut.createdAt,
        updatedAt: whatsappOptOut.updatedAt,
      })
      .from(whatsappOptOut)
      .where(eq(whatsappOptOut.workspaceId, workspaceId))
      .orderBy(desc(whatsappOptOut.updatedAt), desc(whatsappOptOut.id))
      .limit(limits.whatsappOptOuts + 1),
    limits.whatsappOptOuts,
  );

  // Consent on Telegram bots and Pages (missions, #648).
  const channelOptOuts = capped(
    await tx
      .select({
        id: channelOptOut.id,
        channel: channelOptOut.channel,
        telegramChannelId: channelOptOut.telegramChannelId,
        metaChannelId: channelOptOut.metaChannelId,
        contactId: channelOptOut.contactId,
        optedOut: channelOptOut.optedOut,
        keyword: channelOptOut.keyword,
        eventAt: channelOptOut.eventAt,
        createdAt: channelOptOut.createdAt,
        updatedAt: channelOptOut.updatedAt,
      })
      .from(channelOptOut)
      .where(eq(channelOptOut.workspaceId, workspaceId))
      .orderBy(desc(channelOptOut.updatedAt), desc(channelOptOut.id))
      .limit(limits.channelOptOuts + 1),
    limits.channelOptOuts,
  );

  const unansweredQuestions = capped(
    await tx
      .select({
        id: unresolvedInquiry.id,
        agentId: unresolvedInquiry.agentId,
        sampleQuestion: unresolvedInquiry.sampleQuestion,
        occurrenceCount: unresolvedInquiry.occurrenceCount,
        status: unresolvedInquiry.status,
        lastConversationId: unresolvedInquiry.lastConversationId,
        lastSeenAt: unresolvedInquiry.lastSeenAt,
        createdAt: unresolvedInquiry.createdAt,
      })
      .from(unresolvedInquiry)
      .where(eq(unresolvedInquiry.workspaceId, workspaceId))
      .orderBy(desc(unresolvedInquiry.lastSeenAt), desc(unresolvedInquiry.id))
      .limit(limits.unansweredQuestions + 1),
    limits.unansweredQuestions,
  );

  const notifications = capped(
    await tx
      .select({
        id: notification.id,
        type: notification.type,
        title: notification.title,
        body: notification.body,
        resourceRef: notification.resourceRef,
        createdAt: notification.createdAt,
      })
      .from(notification)
      .where(eq(notification.workspaceId, workspaceId))
      .orderBy(desc(notification.createdAt), desc(notification.id))
      .limit(limits.notifications + 1),
    limits.notifications,
  );

  const usage = capped(
    await tx
      .select({
        id: aiCostEvent.id,
        agentId: aiCostEvent.agentId,
        model: aiCostEvent.model,
        promptTokens: aiCostEvent.promptTokens,
        completionTokens: aiCostEvent.completionTokens,
        estimatedCostUsd: aiCostEvent.estimatedCostUsd,
        status: aiCostEvent.status,
        createdAt: aiCostEvent.createdAt,
      })
      .from(aiCostEvent)
      .where(eq(aiCostEvent.workspaceId, workspaceId))
      .orderBy(desc(aiCostEvent.createdAt), desc(aiCostEvent.id))
      .limit(limits.usage + 1),
    limits.usage,
  );

  // The same fields the audit API shows admins, without the chain hashes.
  const auditEvents = capped(
    await tx
      .select({
        id: auditEvent.id,
        sequenceNumber: auditEvent.sequenceNumber,
        actorType: auditEvent.actorType,
        actorId: auditEvent.actorId,
        action: auditEvent.action,
        resourceType: auditEvent.resourceType,
        resourceId: auditEvent.resourceId,
        ipAddress: auditEvent.ipAddress,
        userAgent: auditEvent.userAgent,
        diff: auditEvent.diff,
        createdAt: auditEvent.createdAt,
      })
      .from(auditEvent)
      .where(eq(auditEvent.workspaceId, workspaceId))
      .orderBy(desc(auditEvent.sequenceNumber), desc(auditEvent.id))
      .limit(limits.auditEvents + 1),
    limits.auditEvents,
  );

  return {
    workspace,
    sections: {
      members,
      invitations,
      agents,
      agentVersions,
      knowledgeSources,
      contacts,
      contactFields,
      contactNotes,
      contactMemory: contactMemoryRows,
      contactSegments,
      conversations,
      messages,
      messageTranslations,
      conversationAnalyses,
      attachments,
      feedback,
      helpdeskTickets,
      missions,
      missionContacts,
      campaigns,
      campaignRecipients,
      leads,
      appointments,
      whatsappOptOuts,
      channelOptOuts,
      unansweredQuestions,
      notifications,
      usage,
      auditEvents,
    } satisfies Record<WorkspaceExportSection, unknown>,
  };
}

type Sections = Awaited<ReturnType<typeof readSections>>["sections"];

export type WorkspaceExportFile = {
  format: typeof WORKSPACE_EXPORT_FORMAT;
  workspaceId: string;
  exportedAt: string;
  limits: WorkspaceExportLimits;
  truncated: Record<WorkspaceExportSection, boolean>;
  workspace: Awaited<ReturnType<typeof readSections>>["workspace"];
} & { [K in WorkspaceExportSection]: Sections[K]["rows"] };

export interface WorkspaceExportResult {
  file: WorkspaceExportFile;
  /** Rows per section: what the audit event records (no row content). */
  counts: Record<WorkspaceExportSection, number>;
  /** Sections cut at their cap. */
  truncated: WorkspaceExportSection[];
}

const SECTIONS = Object.keys(
  WORKSPACE_EXPORT_LIMITS,
) as WorkspaceExportSection[];

export async function buildWorkspaceExport(
  workspaceId: string,
  options: BuildWorkspaceExportOptions = {},
): Promise<WorkspaceExportResult> {
  const limits: WorkspaceExportLimits = {
    ...WORKSPACE_EXPORT_LIMITS,
    ...options.limits,
  };
  const { workspace, sections } = await db.transaction(
    (tx) => readSections(tx, workspaceId, limits),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );

  const rows = Object.fromEntries(
    SECTIONS.map((key) => [key, sections[key].rows]),
  ) as { [K in WorkspaceExportSection]: Sections[K]["rows"] };
  const truncatedMap = Object.fromEntries(
    SECTIONS.map((key) => [key, sections[key].truncated]),
  ) as Record<WorkspaceExportSection, boolean>;
  const counts = Object.fromEntries(
    SECTIONS.map((key) => [key, sections[key].rows.length]),
  ) as Record<WorkspaceExportSection, number>;

  return {
    file: {
      format: WORKSPACE_EXPORT_FORMAT,
      workspaceId,
      exportedAt: new Date().toISOString(),
      limits,
      truncated: truncatedMap,
      workspace,
      ...rows,
    },
    counts,
    truncated: SECTIONS.filter((key) => truncatedMap[key]),
  };
}

// handlers/callback_query.js — runs on each callback_query update (button clicks)

import { api } from 'sdk';
import { generateIdea } from '../lib/agent.js';
import { markPosted, markRejected, getIdeaById, savePendingEdit, getPendingEdit, deletePendingEdit, getUserByTelegramId, getUserById, updateUserOnboardingStep, updateUserCategories, updateUserBotDisplayName, updateUserShowSourceLink, updateUserDotPunctuation, updateRecommendationSettings, getDashboardStats, getAllUsers, getAllPosts, createPost, getUserPosts, updateUserChannelId, updateUserType, addUserChannel, getUserChannels, deleteUserChannel, getUserChannelById, setPendingChannelAdd, getPendingChannelAdd, clearPendingChannelAdd, migrateUserChannels, removeDuplicateChannels, getCustomSources, deleteCustomSource, getContentStructure, getContentStructures, getAutoPostSchedule, getAutoPostSchedules, getRepetitiveTaskSchedule, getRepetitiveTaskSchedules, getAutoPostScheduleById, saveContentStructure, deleteContentStructure, createAutoPostSchedule, updateAutoPostSchedule, toggleAutoPostSchedule, deleteAutoPostSchedule, getDueAutoPostSchedules, updateAutoPostLastPosted, recordPostInteraction, getPostReactionsSummary, clearUserData, clearUserPosts, deleteUser, recordUserActivity, getCreatorsRanking } from '../lib/database.js';
import { parseAutoPostPlatforms, serializeAutoPostPlatforms } from '../lib/autopost_platforms.js';
import { BotApiError } from 'sdk';
import { TRUE_FEED_CHANNEL_ID, TEST_CHANNEL_ID } from '../lib/secrets.js';
import { NEWS_PLATFORMS, NEWS_CATEGORIES, fetchRSSFeed, getPlatformById, formatNewsArticle, translateToAmharic, directTranslateToAmharic, directTranslateToLanguage, SUPPORTED_LANGUAGES } from '../lib/news.js';
import { normalizeChannelId, extractChannelFromMessage, formatChannelHandle, formatIntervalDisplay, checkBotAdminStatus, resolveChannelMetadata } from '../lib/channel.js';
import { fetchEthiopianDollarRates, fetchBTCPrice, formatEthiopianRates, formatBTCPrice } from '../lib/rates.js';
import { processSingleAutoPost, checkAndTriggerDueAutoPosts } from '../lib/autopost_service.js';
import { showAutoPostCategoryPicker, showAutoPostPlatformPicker, showAutoPostIntervalPicker, showAutoPostLanguagePicker, showAutoPostAddChannelPicker, showGroupAutoPostIntervalPicker, showGroupCategoryPicker, showGroupPlatformPicker, showGroupLanguagePicker, showScheduleCategoryPicker, showSchedulePlatformPicker, showScheduleLanguagePicker, showScheduleIntervalPicker, showRepetitiveIntervalPicker } from '../lib/autopost_ui.js';
import { getDailyRecommendations } from '../lib/recommendations.js';
import { checkAndTriggerDueRecommendations } from '../lib/recommendation_service.js';

const OWNER_CHAT_ID = 685669468;

/**
 * Helper to edit previous bot message in-place to save chat space instead of dropping a new message.
 * Falls back to sendMessage if editing fails (e.g. if previous message contained media or was deleted).
 */
async function editOrReply(callbackQuery, options) {
  if (callbackQuery && callbackQuery.message && callbackQuery.message.message_id) {
    try {
      return await api.editMessageText({
        chat_id: callbackQuery.message.chat.id,
        message_id: callbackQuery.message.message_id,
        text: options.text,
        parse_mode: options.parse_mode,
        reply_markup: options.reply_markup,
        disable_web_page_preview: options.disable_web_page_preview
      });
    } catch (e) {
      const err = (e && (e.message || e.description)) || '';
      if (err.includes('message is not modified')) {
        return null;
      }
      try {
        await api.deleteMessage({
          chat_id: callbackQuery.message.chat.id,
          message_id: callbackQuery.message.message_id
        });
      } catch (_) {}
      return await api.sendMessage(options);
    }
  }
  return await api.sendMessage(options);
}


/**
 * Top funny meme / sticker reaction types definition
 * Emojis and labels representing popular funny sticker emotions (lol/dead, mindblown, chad/cool, shocked/crying)
 */
export const FUNNY_STICKER_REACTIONS = [
  { id: 'lol', emoji: '🤣', label: 'Dead', stickerUrl: 'https://app8909892200.tgcloud.ai/stickers/laugh.gif' },
  { id: 'mindblown', emoji: '🤯', label: 'Mindblown', stickerUrl: 'https://cdn-icons-png.flaticon.com/512/742/742752.png' },
  { id: 'chad', emoji: '😎', label: 'Chad', stickerUrl: 'https://cdn-icons-png.flaticon.com/512/742/742750.png' },
  { id: 'shocked', emoji: '💀', label: 'Cooked', stickerUrl: 'https://cdn-icons-png.flaticon.com/512/742/742817.png' },
  { id: 'fire', emoji: '🔥', label: 'Fire', stickerUrl: 'https://cdn-icons-png.flaticon.com/512/742/742774.png' }
];

const CONTENT_STRUCTURE_LANGUAGES = {
  am: { name: 'Amharic', label: 'አማርኛ (Amharic)' },
  ti: { name: 'Tigrinya', label: 'ትግርኛ (Tigrinya)' },
  om: { name: 'Afaan Oromoo', label: 'Afaan Oromoo' },
  en: { name: 'English', label: 'English (Original)' }
};

function contentStructureLangName(code) {
  return CONTENT_STRUCTURE_LANGUAGES[code]?.name || 'Amharic';
}

function contentStructureChannelForRef(userChannels, ref) {
  if (ref === 'd') return null;
  const idx = parseInt(ref, 10);
  return Number.isInteger(idx) ? (userChannels[idx] || null) : null;
}

function contentStructureChannelIdForRef(userChannels, ref) {
  return contentStructureChannelForRef(userChannels, ref)?.channel_id || null;
}

function findContentStructureForChannel(structures, channelId) {
  if (channelId) {
    const exact = structures.find(s => s.channel_id === channelId);
    if (exact) return exact;
  }
  return structures.find(s => !s.channel_id) || structures[0] || null;
}

async function showContentStructureLanguagePicker(chatId, callbackPrefix, backData, title, currentLang = null, callbackQuery = null) {
  const langButton = (code) => ({
    text: `${currentLang === code ? '✅ ' : ''}${CONTENT_STRUCTURE_LANGUAGES[code].label}`,
    callback_data: `${callbackPrefix}_${code}`
  });
  const keyboard = [
    [langButton('am'), langButton('ti')],
    [langButton('om'), langButton('en')],
    [{ text: '« Back', callback_data: backData }]
  ];
  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `🌐 <b>${title}</b>\n\nChoose the language for generated news posts based on this content structure.`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

/**
 * Build reaction buttons keyboard for published posts
 * Disabled by default to remove inline reaction emojis from channel posts
 */
export function buildPostReactionKeyboard(postId, counts = {}) {
  return null;
}

/**
 * Helper function to show the main menu for public users
 */
async function showMainMenu(chatId, isOwner = false, callbackQuery = null) {
  const keyboard = [
    [
      { text: 'Content', callback_data: 'generate_content' },
      { text: 'Settings', callback_data: 'settings' }
    ],
    [
      { text: '🏆 Creator Rankings', callback_data: 'view_rankings' }
    ],
    [
      { text: 'Refresh', callback_data: 'refresh_menu' }
    ],
    [
      { text: 'Switch to Guest Mode', callback_data: 'switch_to_guest' }
    ],
    [
      { text: 'Back', callback_data: 'back' }
    ]
  ];

  // Add analytics and rank dashboard button for owner only
  if (isOwner) {
    keyboard.splice(4, 0, [
      { text: 'Manage Users', callback_data: 'owner_manage_users' },
      { text: 'Analytics Dashboard', web_app: { url: 'https://app8909892200.tgcloud.ai/' } }
    ], [
      { text: '🌟 Open Rank Dashboard', web_app: { url: 'https://app8909892200.tgcloud.ai/rank.html' } }
    ]);
  }

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: 'TF Content Creator\n\nWhat would you like to do?',
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

/**
 * Helper function to show the guest menu
 */
async function showGuestMenu(chatId, callbackQuery = null) {
  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: ' TF Guest Mode\n\n',
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Content', callback_data: 'get_news' }
        ],
        [
          { text: 'Settings', callback_data: 'settings' }
        ],
        [
          { text: ' Switch to User Mode', callback_data: 'switch_to_user' }
        ],
        [
          { text: 'Refresh', callback_data: 'refresh_guest_menu' }
        ],
        [
          { text: 'Back', callback_data: 'back' }
        ]
      ]
    }
  });
}

/**
 * Helper to show the channel picker used when adding a repetitive task
 */
async function showRepChannelPicker(chatId, telegramUserId, callbackQuery = null) {
  const user = await getUserByTelegramId(telegramUserId);
  const userChannels = await getUserChannels(user.id);
  const keyboard = userChannels.map(c => [{
    text: `📢 ${c.channel_name || c.channel_id}`,
    callback_data: `rep_pick_chn_${c.channel_id}`
  }]);
  keyboard.push([{ text: '➕ Add Channel', callback_data: 'add_channel' }]);
  keyboard.push([{ text: 'Back', callback_data: 'repetitive_task' }]);

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `🔁 <b>Select Channel for Repetitive Task</b>\n\nChoose the channel where you want your repetitive announcement or message posted periodically:`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

/**
 * Helper function to show the next news article
 */
async function showNextArticle(callbackQuery, platformId, currentIndex) {
  let platform = getPlatformById(platformId);
  const userId = callbackQuery.from.id;
  const user = await getUserByTelegramId(userId);

  // Handle custom sources
  if (!platform && platformId.startsWith('custom_')) {
    const customSourceId = parseInt(platformId.replace('custom_', ''));
    const customSources = user ? await getCustomSources(user.id) : [];
    const customSource = customSources.find(s => s.id === customSourceId);
    if (customSource) {
      platform = {
        id: platformId,
        name: customSource.source_name,
        category: 'custom',
        url: customSource.source_url,
        isCustom: true
      };
    }
  }

  if (!platform) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Platform not found.',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Back', callback_data: 'back' }
          ]
        ]
      }
    });
    return;
  }

  try {
    // Show loading message
    const loadingMessage = await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ` Fetching next article from ${platform.name}...`,
    });

    const articles = await fetchRSSFeed(platform.url, platform.name);
    const nextIndex = currentIndex + 1;

    if (nextIndex >= articles.length) {
      await api.deleteMessage({
        chat_id: callbackQuery.message.chat.id,
        message_id: loadingMessage.message_id,
      });
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' No more articles from this platform.',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Refresh', callback_data: `news_platform_${platformId}` },
              { text: 'Back', callback_data: 'back' }
            ]
          ]
        }
      });
      return;
    }

    const article = articles[nextIndex];

    // Get user channel link for content creator attribution (only for non-guest users)
    let userChannelLink = null;
    if (user && user.user_type !== 'guest') {
      // Get channels from user_channels table
      const userChannels = await getUserChannels(user.id);
      if (userChannels.length > 0) {
        // Use the first channel or the main channel if available
        const mainChannel = userChannels.find(c => c.is_main === 1) || userChannels[0];
        const rawName = mainChannel.channel_name || mainChannel.channel_id;
        userChannelLink = formatChannelHandle(rawName);
      }
    }

    const showSourceLink = user?.show_source_link === 1;
    const useDotPunctuation = user?.use_dot_punctuation === 1;
    const articleText = await formatNewsArticle(article, userChannelLink, showSourceLink, useDotPunctuation, userId);

    // Delete loading message
    await api.deleteMessage({
      chat_id: callbackQuery.message.chat.id,
      message_id: loadingMessage.message_id,
    });

    // Determine keyboard based on user type and test channel availability
    const isOwner = userId === OWNER_CHAT_ID;
    let keyboard;

    if (isOwner) {
      keyboard = [
        [
          { text: 'TrueFeed', callback_data: `news_truefeed_${platformId}_${nextIndex}` },
          { text: 'Test', callback_data: `news_test_${platformId}_${nextIndex}` }
        ],
        [
          { text: 'Direct Translate', callback_data: `news_direct_pick_${platformId}_${nextIndex}` },
          { text: 'Edit', callback_data: `news_edit_${platformId}_${nextIndex}` }
        ],
        [
          { text: 'Skip', callback_data: `news_skip_${platformId}_${nextIndex}` }
        ],
        [
          { text: 'Back', callback_data: 'get_news' }
        ]
      ];
    } else if (user?.user_type === 'guest') {
      // Guest mode - no posting, just edit and skip
      keyboard = [
        [
          { text: 'Direct Translate', callback_data: `news_direct_pick_${platformId}_${nextIndex}` },
          { text: 'Edit', callback_data: `news_edit_${platformId}_${nextIndex}` }
        ],
        [
          { text: 'Skip', callback_data: `news_skip_${platformId}_${nextIndex}` }
        ],
        [
          { text: 'Back', callback_data: 'get_news' }
        ]
      ];
    } else {
      // User mode - can post to channels
      const hasTestChannel = user && user.test_channel_id;

      if (hasTestChannel) {
        keyboard = [
          [
            { text: ' Main Channel', callback_data: `news_user_channel_${platformId}_${nextIndex}` },
            { text: 'Test Channel', callback_data: `news_user_test_channel_${platformId}_${nextIndex}` }
          ],
          [
            { text: 'Direct Translate', callback_data: `news_direct_pick_${platformId}_${nextIndex}` },
            { text: 'Edit', callback_data: `news_edit_${platformId}_${nextIndex}` }
          ],
          [
            { text: 'Skip', callback_data: `news_skip_${platformId}_${nextIndex}` }
          ],
          [
            { text: 'Back', callback_data: 'get_news' }
          ]
        ];
      } else {
        keyboard = [
          [
            { text: ' Post to Channel', callback_data: `news_user_channel_${platformId}_${nextIndex}` }
          ],
          [
            { text: 'Direct Translate', callback_data: `news_direct_pick_${platformId}_${nextIndex}` },
            { text: 'Edit', callback_data: `news_edit_${platformId}_${nextIndex}` }
          ],
          [
            { text: 'Skip', callback_data: `news_skip_${platformId}_${nextIndex}` }
          ],
          [
            { text: 'Back', callback_data: 'get_news' }
          ]
        ];
      }
    }

    // Send with video if available, otherwise image, otherwise just text
    if (article.video) {
      try {
        await api.sendVideo({
          chat_id: callbackQuery.message.chat.id,
          video: article.video,
          caption: articleText,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: keyboard
          }
        });
      } catch (videoError) {
        console.error('Failed to send video, falling back to image:', videoError.message);
        // Fallback to image if video fails
        if (article.image) {
          try {
            await api.sendPhoto({
              chat_id: callbackQuery.message.chat.id,
              photo: article.image,
              caption: articleText,
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: keyboard
              }
            });
          } catch (photoError) {
            console.error('Failed to send photo, falling back to text:', photoError.message);
            await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
              text: articleText,
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: keyboard
              }
            });
          }
        } else {
          await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
            text: articleText,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: keyboard
            }
          });
        }
      }
    } else if (article.image) {
      try {
        await api.sendPhoto({
          chat_id: callbackQuery.message.chat.id,
          photo: article.image,
          caption: articleText,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: keyboard
          }
        });
      } catch (photoError) {
        console.error('Failed to send photo, falling back to text:', photoError.message);
        // Fallback to text if photo fails
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: articleText,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: keyboard
          }
        });
      }
    } else {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: articleText,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: keyboard
        }
      });
    }

  } catch (error) {
    console.error('Error showing next article:', error);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ` Failed to load next article: ${error.message}`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Back', callback_data: 'back' }
          ]
        ]
      }
    });
  }
}

export default async function (callbackQuery, ctx) {
  const userId = callbackQuery.from.id;
  const username = callbackQuery.from.username;
  const firstName = callbackQuery.from.first_name || '';

  const data = callbackQuery.data;
  console.log('Callback received:', data, 'from user:', userId);

  // Track button / callback query user activity
  try {
    recordUserActivity(userId, username, firstName, 'button_click', data).catch(e => console.error('Activity track error:', e.message));
  } catch (_) {}

  // Proactively check and execute any due scheduled auto posts in background
  try {
    checkAndTriggerDueAutoPosts().catch(e => console.error('AutoPost check error:', e.message));
  } catch (_) {}

  // Handle reaction on posted channel content (e.g., react:like:123 or react:fire:123)
  if (data && data.startsWith('react:')) {
    const parts = data.split(':');
    const reactionType = parts[1] || 'like';
    const postId = parseInt(parts[2], 10);
    const channelId = callbackQuery.message?.chat?.id || null;

    try {
      const username = callbackQuery.from.username ? `@${callbackQuery.from.username}` : null;
      const firstName = callbackQuery.from.first_name || '';

      const result = await recordPostInteraction(postId, channelId, userId, username, firstName, reactionType);
      const summary = await getPostReactionsSummary(postId);

      const stickerDef = FUNNY_STICKER_REACTIONS.find(s => s.id === reactionType);
      const stickerSymbol = stickerDef ? stickerDef.emoji : (reactionType === 'like' ? '❤️' : reactionType);
      const alertMsg = result.action === 'added'
        ? `You reacted with ${stickerSymbol} ${stickerDef ? stickerDef.label : ''}!`
        : `Reaction removed!`;

      try {
        await api.answerCallbackQuery({
          callback_query_id: callbackQuery.id,
          text: alertMsg,
        });
      } catch (_) {}

      // Update button counters on the post
      const updatedKeyboard = buildPostReactionKeyboard(postId, summary.counts);
      if (callbackQuery.message?.message_id && callbackQuery.message?.chat?.id) {
        try {
          await api.editMessageReplyMarkup({
            chat_id: callbackQuery.message.chat.id,
            message_id: callbackQuery.message.message_id,
            reply_markup: {
              inline_keyboard: updatedKeyboard
            }
          });
        } catch (e) {
          console.log('Failed to update inline reaction markup:', e.message);
        }
      }
    } catch (err) {
      console.error('Error handling reaction callback:', err.message);
    }
    return;
  }

  // Answer the callback query (skip if it might be old)
  try {
    await api.answerCallbackQuery({
      callback_query_id: callbackQuery.id,
    });
  } catch (e) {
    console.log('Callback query already answered or expired:', e.message);
  }

  // Proactively check and execute any due scheduled recommendations in background
  try {
    checkAndTriggerDueRecommendations().catch(e => console.error('Recommendation check error:', e.message));
  } catch (_) {}

  // Handle User/Guest choice
  if (data === 'choose_user') {
    const user = await getUserByTelegramId(userId);

    // Check if user has already completed onboarding
    if (user && user.onboarding_step === 'completed') {
      await updateUserType(userId, 'user');
      await showMainMenu(callbackQuery.message.chat.id, userId === OWNER_CHAT_ID, callbackQuery);
      return;
    }

    // Only start onboarding for new users
    await updateUserType(userId, 'user');
    await updateUserOnboardingStep(userId, 'join_channel');
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'User Mode Selected!\n\nTo get started, please join our TF channel first:',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Join TF Channel', url: 'https://t.me/true_feed' }
          ],
          [
            { text: 'I\'ve Joined', callback_data: 'check_join' }
          ]
        ]
      }
    });
    return;
  }

  if (data === 'choose_guest') {
    const user = await getUserByTelegramId(userId);

    // Check if user has already completed onboarding
    if (user && user.onboarding_step === 'completed') {
      await updateUserType(userId, 'guest');
      await showGuestMenu(callbackQuery.message.chat.id, callbackQuery);
      return;
    }

    // Only set onboarding for new users
    await updateUserType(userId, 'guest');
    await updateUserOnboardingStep(userId, 'guest_ready');
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Guest Mode Activated!\n\nYou can now browse and translate news without setting up a channel.',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Content', callback_data: 'get_news' },
            { text: 'Rates', callback_data: 'get_rates' }
          ],
          [
            { text: 'Settings', callback_data: 'settings' }
          ]
        ]
      }
    });
    return;
  }

  if (data === 'refresh_user_type') {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Welcome to TF',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'User', callback_data: 'choose_user' },
            { text: ' Guest', callback_data: 'choose_guest' }
          ],
          [
            { text: 'Refresh', callback_data: 'refresh_user_type' }
          ],
          [
            { text: 'Back', callback_data: 'back' }
          ]
        ]
      }
    });
    return;
  }

  if (data === 'switch_to_user') {
    const user = await getUserByTelegramId(userId);

    // Check if user has already completed onboarding
    if (user && user.onboarding_step === 'completed') {
      await updateUserType(userId, 'user');
      await showMainMenu(callbackQuery.message.chat.id, userId === OWNER_CHAT_ID, callbackQuery);
      return;
    }

    await updateUserType(userId, 'user');
    await updateUserOnboardingStep(userId, 'join_channel');
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Switching to User Mode...\n\nTo get started, please join our TF channel first:',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Join TF Channel', url: 'https://t.me/true_feed' }
          ],
          [
            { text: 'I\'ve Joined', callback_data: 'check_join' }
          ]
        ]
      }
    });
    return;
  }

  if (data === 'switch_to_guest') {
    const user = await getUserByTelegramId(userId);

    // Check if user has already completed onboarding
    if (user && user.onboarding_step === 'completed') {
      await updateUserType(userId, 'guest');
      await showGuestMenu(callbackQuery.message.chat.id, callbackQuery);
      return;
    }

    // Only set onboarding for new users
    await updateUserType(userId, 'guest');
    await updateUserOnboardingStep(userId, 'guest_ready');
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Switched to Guest Mode!\n\nYou can now browse and translate news without setting up a channel.',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Content', callback_data: 'get_news' },
            { text: 'Rates', callback_data: 'get_rates' }
          ],
          [
            { text: 'Settings', callback_data: 'settings' }
          ],
          [
            { text: ' Switch to User Mode', callback_data: 'switch_to_user' }
          ],
          [
            { text: 'Refresh', callback_data: 'refresh_guest_menu' }
          ],
          [
            { text: 'Back', callback_data: 'back' }
          ]
        ]
      }
    });
    return;
  }

  // Handle refresh menu buttons
  if (data === 'refresh_menu') {
    const user = await getUserByTelegramId(userId);
    if (user && user.user_type === 'user' && user.onboarding_step === 'completed') {
      await showMainMenu(callbackQuery.message.chat.id, userId === OWNER_CHAT_ID, callbackQuery);
    }
    return;
  }

  if (data === 'refresh_guest_menu') {
    const user = await getUserByTelegramId(userId);
    if (user && user.user_type === 'guest') {
      await showGuestMenu(callbackQuery.message.chat.id, callbackQuery);
    }
    return;
  }

  // Handle public onboarding callbacks (no auth check)
  if (data === 'check_join') {
    await handleCheckJoin(callbackQuery, userId);
    return;
  }

  if (data === 'change_channel') {
    await handleChangeChannel(callbackQuery, userId);
    return;
  }

  if (data === 'bot_admin_added') {
    await handleBotAdminAdded(callbackQuery, userId);
    return;
  }

  if (data.startsWith('select_category_')) {
    await handleSelectCategory(callbackQuery, userId, data);
    return;
  }

  if (data === 'add_custom_source') {
    await handleAddCustomSource(callbackQuery, userId);
    return;
  }

  if (data === 'complete_setup') {
    await handleCompleteSetup(callbackQuery, userId);
    return;
  }

  if (data === 'generate_content') {
    await handleGenerateContent(callbackQuery, userId);
    return;
  }

  if (data === 'get_rates') {
    await handleGetRates(callbackQuery, userId);
    return;
  }

  if (data === 'get_credits') {
    await handleGetCredits(callbackQuery, userId);
    return;
  }

  if (data === 'rate_dollar') {
    await handleDollarRate(callbackQuery, userId);
    return;
  }

  if (data === 'rate_btc') {
    await handleBTCRate(callbackQuery, userId);
    return;
  }

  if (data.startsWith('news_user_channel_')) {
    await handlePostToUserChannel(callbackQuery, userId, data);
    return;
  }

  if (data.startsWith('news_user_test_channel_')) {
    await handlePostToUserTestChannel(callbackQuery, userId, data);
    return;
  }

  if (data.startsWith('news_direct_pick_')) {
    const parts = data.replace('news_direct_pick_', '').split('_');
    const platformId = parts.slice(0, -1).join('_');
    const currentIndex = parseInt(parts[parts.length - 1], 10);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: '🌐 <b>Choose Translation Language:</b>\n\nSelect which language you want to directly translate this article to (exact content preserved):',
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'አማርኛ (Amharic)', callback_data: `news_direct_am_${platformId}_${currentIndex}` }
          ],
          [
            { text: 'ትግርኛ (Tigrinya)', callback_data: `news_direct_ti_${platformId}_${currentIndex}` }
          ],
          [
            { text: 'Afaan Oromoo', callback_data: `news_direct_om_${platformId}_${currentIndex}` }
          ],
          [
            { text: 'Cancel', callback_data: `news_skip_${platformId}_${currentIndex}` }
          ]
        ]
      }
    });
    return;
  }

  if (data.startsWith('news_translate_') || data.startsWith('news_direct_')) {
    await handleTranslate(callbackQuery, userId, data);
    return;
  }

  if (data === 'direct_translate_menu') {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: '🌐 <b>Direct Translation</b>\n\nChoose your target language for direct translation without content modification:',
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'አማርኛ (Amharic)', callback_data: 'direct_translate_lang_am' }
          ],
          [
            { text: 'ትግርኛ (Tigrinya)', callback_data: 'direct_translate_lang_ti' }
          ],
          [
            { text: 'Afaan Oromoo', callback_data: 'direct_translate_lang_om' }
          ],
          [
            { text: 'Back', callback_data: 'back' }
          ]
        ]
      }
    });
    return;
  }

  if (data.startsWith('direct_translate_lang_')) {
    const lang = data.replace('direct_translate_lang_', '');
    const langInfo = SUPPORTED_LANGUAGES[lang] || SUPPORTED_LANGUAGES.am;
    await setPendingChannelAdd(userId, `waiting_direct_${lang}`);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `🌐 <b>Direct Translation to ${langInfo.label}</b>\n\nSend or forward any English text, news article, or message here.\n\nThe bot will directly translate it to natural ${langInfo.name} without modifying, summarizing, or changing any of the content.`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Back', callback_data: 'direct_translate_menu' }]
        ]
      }
    });
    return;
  }

  // Public news handlers (before owner check)
  if (data === 'get_news') {
    const user = await getUserByTelegramId(userId);
    const customSources = user ? await getCustomSources(user.id) : [];

    const keyboard = [];
    for (let i = 0; i < NEWS_CATEGORIES.length; i += 3) {
      const row = [];
      for (let j = 0; j < 3 && i + j < NEWS_CATEGORIES.length; j++) {
        row.push({
          text: NEWS_CATEGORIES[i + j].name,
          callback_data: `news_cat_${NEWS_CATEGORIES[i + j].id}`
        });
      }
      keyboard.push(row);
    }

    // My Sources button if user has custom sources
    if (customSources.length > 0) {
      keyboard.push([
        { text: `My Sources (${customSources.length})`, callback_data: 'news_cat_custom' },
        { text: 'Add Source', callback_data: 'add_custom_source' }
      ]);
    } else {
      keyboard.push([
        { text: 'Add Source', callback_data: 'add_custom_source' }
      ]);
    }

    keyboard.push([
      { text: 'All Sources', callback_data: 'news_cat_all' },
      { text: 'Refresh', callback_data: 'get_news' }
    ]);
    keyboard.push([
      { text: 'Back', callback_data: 'back' }
    ]);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Select a news category:',
      reply_markup: {
        inline_keyboard: keyboard
      }
    });
    return;
  }

  if (data.startsWith('news_cat_')) {
    const catId = data.replace('news_cat_', '');
    let platforms = catId === 'all'
      ? NEWS_PLATFORMS
      : NEWS_PLATFORMS.filter(p => p.category === catId);

    // Handle custom sources category
    if (catId === 'custom') {
      const user = await getUserByTelegramId(userId);
      if (user) {
        const customSources = await getCustomSources(user.id);
        if (customSources.length > 0) {
          platforms = customSources.map((source, index) => ({
            id: `custom_${source.id}`,
            name: ` ${source.source_name}`,
            category: 'custom',
            url: source.source_url,
            isCustom: true
          }));
        } else {
          await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
            text: ' You have no custom sources yet.\n\nAdd custom sources during setup or in settings.',
            reply_markup: {
              inline_keyboard: [
                [
                  { text: 'Back', callback_data: 'get_news' }
                ]
              ]
            }
          });
          return;
        }
      }
    }

    // Add custom sources for "all" category
    if (catId === 'all') {
      const user = await getUserByTelegramId(userId);
      if (user) {
        const customSources = await getCustomSources(user.id);
        if (customSources.length > 0) {
          const customPlatforms = customSources.map((source, index) => ({
            id: `custom_${source.id}`,
            name: ` ${source.source_name}`,
            category: 'custom',
            url: source.source_url,
            isCustom: true
          }));
          platforms = [...customPlatforms, ...platforms];
        }
      }
    }

    const keyboard = [];
    for (let i = 0; i < platforms.length; i += 2) {
      const row = [];
      row.push({
        text: platforms[i].name,
        callback_data: `news_platform_${platforms[i].id}`
      });
      if (i + 1 < platforms.length) {
        row.push({
          text: platforms[i + 1].name,
          callback_data: `news_platform_${platforms[i + 1].id}`
        });
      }
      keyboard.push(row);
    }
    if (catId === 'custom') {
      keyboard.push([
        { text: 'Add Another Source', callback_data: 'add_custom_source' }
      ]);
    }
    keyboard.push([
      { text: 'Refresh', callback_data: `news_cat_${catId}` },
      { text: 'Categories', callback_data: 'get_news' }
    ]);

    const catObj = NEWS_CATEGORIES.find(c => c.id === catId);
    const catTitle = catObj ? catObj.name : (catId === 'custom' ? 'My Sources' : 'All Sources');
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `${catTitle} — Choose a source:`,
      reply_markup: {
        inline_keyboard: keyboard
      }
    });
    return;
  }

  if (data.startsWith('news_platform_')) {
    const platformId = data.replace('news_platform_', '');
    let platform = getPlatformById(platformId);
    const isOwner = userId === OWNER_CHAT_ID;
    const user = await getUserByTelegramId(userId);

    // Handle custom sources
    if (!platform && platformId.startsWith('custom_')) {
      const customSourceId = parseInt(platformId.replace('custom_', ''));
      const customSources = user ? await getCustomSources(user.id) : [];
      const customSource = customSources.find(s => s.id === customSourceId);
      if (customSource) {
        platform = {
          id: platformId,
          name: customSource.source_name,
          category: 'custom',
          url: customSource.source_url,
          isCustom: true
        };
      }
    }

    if (!platform) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'Platform not found.',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Back', callback_data: 'back' }
            ]
          ]
        }
      });
      return;
    }

    try {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ` Fetching news from ${platform.name}...`,
      });

      const articles = await fetchRSSFeed(platform.url, platform.name);

      if (articles.length === 0) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ` No news available from ${platform.name}.`,
          reply_markup: {
            inline_keyboard: [
              [
                { text: 'Back', callback_data: 'back' }
              ]
            ]
          }
        });
        return;
      }

      // Show first article with buttons
      const article = articles[0];

      // Get user channel link for content creator attribution (only for non-guest users)
      let userChannelLink = null;
      if (isOwner) {
        userChannelLink = '@true_feed';
      } else if (user && user.user_type !== 'guest') {
        const userChannels = await getUserChannels(user.id);
        if (userChannels.length > 0) {
          const mainChannel = userChannels.find(c => c.is_main === 1) || userChannels[0];
          const rawName = mainChannel.channel_name || mainChannel.channel_id;
          userChannelLink = formatChannelHandle(rawName);
        }
      }

      const showSourceLink = user?.show_source_link === 1;
      const useDotPunctuation = user?.use_dot_punctuation === 1;
      const articleText = await formatNewsArticle(article, userChannelLink, showSourceLink, useDotPunctuation, userId);

      // Different buttons for owner vs user vs guest
      let keyboard;
      if (isOwner) {
        keyboard = [
          [
            { text: 'TrueFeed', callback_data: `news_truefeed_${platformId}_0` },
            { text: 'Test', callback_data: `news_test_${platformId}_0` }
          ],
          [
            { text: 'Direct Translate', callback_data: `news_direct_pick_${platformId}_0` },
            { text: 'Edit', callback_data: `news_edit_${platformId}_0` }
          ],
          [
            { text: 'Skip', callback_data: `news_skip_${platformId}_0` }
          ],
          [
            { text: 'Back', callback_data: 'back' }
          ]
        ];
      } else if (user?.user_type === 'guest') {
        // Guest mode - no posting, just edit and skip
        keyboard = [
          [
            { text: 'Direct Translate', callback_data: `news_direct_pick_${platformId}_0` },
            { text: 'Edit', callback_data: `news_edit_${platformId}_0` }
          ],
          [
            { text: 'Skip', callback_data: `news_skip_${platformId}_0` }
          ],
          [
            { text: 'Back', callback_data: 'back' }
          ]
        ];
      } else {
        // User mode - can post to channels
        const hasTestChannel = user && user.test_channel_id;

        if (hasTestChannel) {
          keyboard = [
            [
              { text: ' Main Channel', callback_data: `news_user_channel_${platformId}_0` },
              { text: 'Test Channel', callback_data: `news_user_test_channel_${platformId}_0` }
            ],
            [
              { text: 'Direct Translate', callback_data: `news_direct_pick_${platformId}_0` },
              { text: 'Edit', callback_data: `news_edit_${platformId}_0` }
            ],
            [
              { text: 'Skip', callback_data: `news_skip_${platformId}_0` }
            ],
            [
              { text: 'Back', callback_data: 'back' }
            ]
          ];
        } else {
          keyboard = [
            [
              { text: ' Post to Channel', callback_data: `news_user_channel_${platformId}_0` }
            ],
            [
              { text: 'Direct Translate', callback_data: `news_direct_pick_${platformId}_0` },
              { text: 'Edit', callback_data: `news_edit_${platformId}_0` }
            ],
            [
              { text: 'Skip', callback_data: `news_skip_${platformId}_0` }
            ],
            [
              { text: 'Back', callback_data: 'back' }
            ]
          ];
        }
      }

      // Send with video if available, otherwise image, otherwise just text
      if (article.video) {
        try {
          await api.sendVideo({
            chat_id: callbackQuery.message.chat.id,
            video: article.video,
            caption: articleText,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: keyboard
            }
          });
        } catch (videoError) {
          console.error('Failed to send video, falling back to image:', videoError.message);
          // Fallback to image if video fails
          if (article.image) {
            try {
              await api.sendPhoto({
                chat_id: callbackQuery.message.chat.id,
                photo: article.image,
                caption: articleText,
                parse_mode: 'HTML',
                reply_markup: {
                  inline_keyboard: keyboard
                }
              });
            } catch (photoError) {
              console.error('Failed to send photo, falling back to text:', photoError.message);
              await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
                text: articleText,
                parse_mode: 'HTML',
                reply_markup: {
                  inline_keyboard: keyboard
                }
              });
            }
          } else {
            await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
              text: articleText,
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: keyboard
              }
            });
          }
        }
      } else if (article.image) {
        try {
          await api.sendPhoto({
            chat_id: callbackQuery.message.chat.id,
            photo: article.image,
            caption: articleText,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: keyboard
            }
          });
        } catch (photoError) {
          console.error('Failed to send photo, falling back to text:', photoError.message);
          // Fallback to text if photo fails
          await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
            text: articleText,
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: keyboard
            }
          });
        }
      } else {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: articleText,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: keyboard
          }
        });
      }

    } catch (error) {
      console.error('Error fetching news:', error);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ` Failed to fetch news: ${error.message}`,
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Back', callback_data: 'back' }
            ]
          ]
        }
      });
    }
    return;
  }

  if (data.startsWith('news_skip_')) {
    const parts = data.replace('news_skip_', '').split('_');
    const platformId = parts[0];
    const currentIndex = parseInt(parts[1]);

    await showNextArticle(callbackQuery, platformId, currentIndex);
    return;
  }

  if (data.startsWith('news_edit_')) {
    console.log('news_edit callback received:', data);
    const parts = data.replace('news_edit_', '').split('_');
    const platformId = parts[0];
    const currentIndex = parseInt(parts[1]);

    // Extract image from the current message if it was a photo message
    let imageUrl = null;
    if (callbackQuery.message?.photo && callbackQuery.message.photo.length > 0) {
      imageUrl = callbackQuery.message.photo[callbackQuery.message.photo.length - 1].file_id;
    } else {
      // Fallback: look up article from RSS feed
      const platform = getPlatformById(platformId);
      if (platform) {
        try {
          const articles = await fetchRSSFeed(platform.url, platform.name);
          if (articles && articles[currentIndex] && articles[currentIndex].image) {
            imageUrl = articles[currentIndex].image;
          }
        } catch (e) {
          console.error('Error fetching article image for edit:', e);
        }
      }
    }

    console.log('Saving pending edit with image:', imageUrl);

    // Create a placeholder pending edit so the message handler knows
    // the user's next message is an edit (not a random message) and retains the image
    await savePendingEdit(callbackQuery.from.id, '__waiting__', imageUrl);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Please send your edited version of the news.\n\nReply with the text you want to post.',
    });
    return;
  }

  // Handle settings button (public)
  if (data === 'settings') {
    const user = await getUserByTelegramId(userId);
    const showSourceLink = user?.show_source_link === 1 ? 'Yes' : 'No';
    const useDotPunctuation = user?.use_dot_punctuation === 1 ? 'Yes' : 'No';
    const categories = user.categories ? JSON.parse(user.categories) : [];
    const categoryNames = categories.map(catId => {
      const cat = NEWS_CATEGORIES.find(c => c.id === catId);
      return cat ? cat.name : catId;
    });
    const categoriesText = categoryNames.length > 0 ? categoryNames.join(', ') : 'None';

    const isOwner = userId === OWNER_CHAT_ID;
    const isGuest = user?.user_type === 'guest';
    const userChannels = await getUserChannels(user.id);

    // Get content structure, auto post, and repetitive task status
    const contentStructure = await getContentStructure(user.id);
    const autoPostSchedules = await getAutoPostSchedules(user.id, 'news');
    const repetitiveSchedules = await getRepetitiveTaskSchedules(user.id);
    const repetitiveSchedule = repetitiveSchedules[0] || null;
    const contentStructureStatus = contentStructure
      ? `Set (${contentStructureLangName(contentStructure.target_lang || 'am')})`
      : 'Not set';
    const autoPostStatus = autoPostSchedules.length === 0
      ? 'Not set'
      : `${autoPostSchedules.length} schedule${autoPostSchedules.length === 1 ? '' : 's'} (${autoPostSchedules.filter(s => s.is_active === 1).length} active)`;
    const repetitiveStatus = repetitiveSchedule
      ? `${repetitiveSchedules.length} task${repetitiveSchedules.length === 1 ? '' : 's'} (${repetitiveSchedules.filter(s => s.is_active === 1).length} active)`
      : 'Not set';

    // Get recommendation settings
    const recommendationsEnabled = user?.recommendations_enabled === 1 ? 'Enabled' : 'Disabled';
    const recommendationInterval = user?.recommendation_interval || 1440;
    const intervalText = recommendationInterval === 1 ? 'Every 1 minute' :
                         recommendationInterval === 60 ? 'Every 1 hour' :
                         recommendationInterval === 240 ? 'Every 4 hours' :
                         recommendationInterval === 480 ? 'Every 8 hours' :
                         'Every 24 hours';

    // Build keyboard - only show channel management for non-guest users
    const keyboard = [
      [
        { text: 'Add Custom Source', callback_data: 'add_custom_source' },
        { text: 'Toggle Source Link', callback_data: 'toggle_source_link' }
      ],
      ...(isOwner ? [[{ text: 'Toggle Dot Punctuation', callback_data: 'toggle_dot_punctuation' }]] : []),
      [
        { text: '📅 Recommendations', callback_data: 'recommendation_settings' }
      ],
    ];

    // Add content structure, auto post, and repetitive task options for non-guest users
    if (!isGuest) {
      keyboard.push(
        [
          { text: 'Content Structure', callback_data: 'content_structure' }
        ],
        [
          { text: '📰 Auto Post', callback_data: 'auto_post' },
          { text: '🔁 Repetitive Task', callback_data: 'repetitive_task' }
        ],
        [
          { text: 'Manage Channels', callback_data: 'manage_channels' }
        ],
        [
          { text: 'Edit Channel Link', callback_data: 'edit_channel_link' },
          { text: ' Add Channel', callback_data: 'add_channel' }
        ]
      );
    }

    keyboard.push([
      { text: 'Back', callback_data: 'back' }
    ]);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `Settings\n\nShow Source Link: ${showSourceLink}${isOwner ? `\nUse Dot Punctuation: ${useDotPunctuation}` : ''}\nYour Categories: ${categoriesText}\n📅 Recommendations: ${recommendationsEnabled} (${intervalText})${!isGuest ? `\nContent Structure: ${contentStructureStatus}\n📰 Auto Post: ${autoPostStatus}\n🔁 Repetitive Task: ${repetitiveStatus}\nYour Channels: ${userChannels.length}` : ''}\n\nWhat would you like to change?`,
      reply_markup: {
        inline_keyboard: keyboard
      }
    });
    return;
  }

  // Handle toggle source link
  if (data === 'toggle_source_link') {
    const user = await getUserByTelegramId(userId);
    const newValue = user?.show_source_link === 1 ? 0 : 1;
    await updateUserShowSourceLink(userId, newValue === 1);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ` Source link ${newValue === 1 ? 'enabled' : 'disabled'}.`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Back', callback_data: 'settings' }
          ]
        ]
      }
    });
    return;
  }

  // Handle toggle dot punctuation (owner only)
  if (data === 'toggle_dot_punctuation') {
    const user = await getUserByTelegramId(userId);
    const newValue = user?.use_dot_punctuation === 1 ? 0 : 1;
    await updateUserDotPunctuation(userId, newValue === 1);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ` Dot punctuation ${newValue === 1 ? 'enabled' : 'disabled'}.`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Back', callback_data: 'settings' }
          ]
        ]
      }
    });
    return;
  }

  // Handle recommendation settings
  if (data === 'recommendation_settings') {
    const user = await getUserByTelegramId(userId);
    const isEnabled = user?.recommendations_enabled === 1;
    const currentInterval = user?.recommendation_interval || 1440;

    const intervalText = currentInterval === 1 ? 'Every 1 minute' :
                         currentInterval === 60 ? 'Every 1 hour' :
                         currentInterval === 240 ? 'Every 4 hours' :
                         currentInterval === 480 ? 'Every 8 hours' :
                         'Every 24 hours';

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `📅 Recommendation Settings\n\nStatus: ${isEnabled ? '✅ Enabled' : '❌ Disabled'}\nFrequency: ${intervalText}\n\nYou'll receive AI-curated news digests based on your selected categories.\n\nWhat would you like to change?`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: isEnabled ? '❌ Disable' : '✅ Enable', callback_data: 'toggle_recommendations' }
          ],
          [
            { text: 'Auto Recommendation Feature', callback_data: 'set_recommendation_interval' }
          ],
          [
            { text: 'Get Now', callback_data: 'get_recommendation_now' }
          ],
          [
            { text: 'Back', callback_data: 'settings' }
          ]
        ]
      }
    });
    return;
  }

  // Handle toggle recommendations
  if (data === 'toggle_recommendations') {
    const user = await getUserByTelegramId(userId);
    const newValue = user?.recommendations_enabled === 1 ? 0 : 1;
    const currentInterval = user?.recommendation_interval || 1440;
    await updateRecommendationSettings(userId, newValue === 1, currentInterval);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ` Recommendations ${newValue === 1 ? 'enabled' : 'disabled'}.`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Back', callback_data: 'settings' }
          ]
        ]
      }
    });
    return;
  }

  // Handle set recommendation interval
  if (data === 'set_recommendation_interval') {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'How often would you like to receive recommendations?',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Every 1 minute', callback_data: 'set_interval_1' }
          ],
          [
            { text: 'Every 1 hour', callback_data: 'set_interval_60' }
          ],
          [
            { text: 'Every 4 hours', callback_data: 'set_interval_240' }
          ],
          [
            { text: 'Every 8 hours', callback_data: 'set_interval_480' }
          ],
          [
            { text: 'Every 24 hours', callback_data: 'set_interval_1440' }
          ],
          [
            { text: 'Back', callback_data: 'recommendation_settings' }
          ]
        ]
      }
    });
    return;
  }

  // Handle interval selection
  if (data.startsWith('set_interval_')) {
    const interval = parseInt(data.replace('set_interval_', ''));
    const user = await getUserByTelegramId(userId);
    const isEnabled = user?.recommendations_enabled === 1;
    await updateRecommendationSettings(userId, isEnabled, interval);

    const intervalText = interval === 1 ? 'Every 1 minute' :
                         interval === 60 ? 'Every 1 hour' :
                         interval === 240 ? 'Every 4 hours' :
                         interval === 480 ? 'Every 8 hours' :
                         'Every 24 hours';

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ` Frequency set to ${intervalText}.`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Back', callback_data: 'recommendation_settings' }
          ]
        ]
      }
    });
    return;
  }

  // Handle get recommendation now
  if (data === 'get_recommendation_now') {
    const loading = await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Fetching your personalized recommendations...',
    });

    try {
      const result = await getDailyRecommendations(userId, true); // Force refresh

      await api.deleteMessage({
        chat_id: callbackQuery.message.chat.id,
        message_id: loading.message_id,
      });

      if (result.digest) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: result.digest,
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [
              [
                { text: 'Back', callback_data: 'settings' }
              ]
            ]
          }
        });
      } else {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: result.message || 'Could not generate recommendations.',
          reply_markup: {
            inline_keyboard: [
              [
                { text: 'Back', callback_data: 'settings' }
              ]
            ]
          }
        });
      }
    } catch (error) {
      await api.deleteMessage({
        chat_id: callbackQuery.message.chat.id,
        message_id: loading.message_id,
      });
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ` Error: ${error.message}`,
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Back', callback_data: 'settings' }
            ]
          ]
        }
      });
    }
    return;
  }

  // Handle manage channels
  if (data === 'manage_channels') {
    await handleManageChannels(callbackQuery, userId);
    return;
  }

  // Handle edit channel link
  if (data === 'edit_channel_link') {
    const user = await getUserByTelegramId(userId);
    const currentChannel = user.channel_name || user.channel_id || 'Not set';

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `✏️ <b>Edit Channel Link</b>\n\nCurrent channel: <code>${currentChannel}</code>\n\nTap <b>"📢 Choose Channel"</b> below to select your channel directly, or send your new username or link:`,
      parse_mode: 'HTML',
      reply_markup: {
        keyboard: [
          [
            {
              text: 'Choose My Channel',
              request_chat: {
                request_id: 5,
                chat_is_channel: true,
                chat_is_created: true,
                request_title: true,
                request_username: true
              }
            },
            {
              text: 'Choose My Group',
              request_chat: {
                request_id: 6,
                chat_is_channel: false,
                chat_is_created: true,
                request_title: true,
                request_username: true
              }
            }
          ]
        ],
        resize_keyboard: true,
        one_time_keyboard: true
      }
    });
    await setPendingChannelAdd(userId, 'edit_channel');
    return;
  }

  // Handle add channel
  if (data === 'add_channel') {
    await handleAddChannelStart(callbackQuery, userId);
    return;
  }

  // Handle content structure button — list channels and let users manage per-channel structure/language
  if (data === 'content_structure') {
    const user = await getUserByTelegramId(userId);
    const userChannels = await getUserChannels(user.id);
    const structures = await getContentStructures(user.id);
    const lines = ['Content Structures\n'];
    const keyboard = [];

    const addStructureRow = (ref, label, structure) => {
      const status = structure ? `Set (${contentStructureLangName(structure.target_lang || 'am')})` : 'Not set';
      lines.push(`• ${label}: ${status}`);
      keyboard.push([{ text: `${structure ? 'Manage' : 'Set'} — ${label}`, callback_data: `cs_view_${ref}` }]);
    };

    for (let i = 0; i < userChannels.length; i++) {
      const channel = userChannels[i];
      const channelStructure = structures.find(s => s.channel_id === channel.channel_id) || null;
      addStructureRow(String(i), channel.channel_name || channel.channel_id, channelStructure);
    }

    const defaultStructure = structures.find(s => !s.channel_id) || null;
    addStructureRow('d', 'Default / All channels', defaultStructure);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `${lines.join('\n')}\n\nSelect a channel to set or manage its content structure and language.`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: keyboard.concat([[{ text: 'Back', callback_data: 'settings' }]])
      }
    });
    return;
  }

  // View/manage one channel's content structure
  if (data.startsWith('cs_view_')) {
    const ref = data.replace('cs_view_', '');
    const user = await getUserByTelegramId(userId);
    const userChannels = await getUserChannels(user.id);
    const structures = await getContentStructures(user.id);
    const channel = contentStructureChannelForRef(userChannels, ref);
    const channelId = channel?.channel_id || null;
    const label = channel ? (channel.channel_name || channel.channel_id) : 'Default / All channels';
    const structure = ref === 'd'
      ? (structures.find(s => !s.channel_id) || null)
      : (structures.find(s => s.channel_id === channelId) || null);

    if (structure) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `Content Structure — ${label}\n\nLanguage: <b>${contentStructureLangName(structure.target_lang || 'am')}</b>\n\nYour current structure:\n\n${structure.structure_template}\n\nWhat would you like to do?`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Change Language', callback_data: `cs_clang_${ref}` }],
            [{ text: 'Edit Structure', callback_data: `cs_edit_${ref}` }],
            [{ text: 'Delete Structure', callback_data: `cs_del_${ref}` }],
            [{ text: 'Back', callback_data: 'content_structure' }]
          ]
        }
      });
    } else {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `Content Structure — ${label}\n\nNo structure set for this channel yet. Choose a language, then send a sample post that represents the desired format and style.`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Set Structure', callback_data: `cs_set_${ref}` }],
            [{ text: 'Back', callback_data: 'content_structure' }]
          ]
        }
      });
    }
    return;
  }

  // Start set/edit flow for a specific channel ref -> choose language first
  if (data.startsWith('cs_set_') || data.startsWith('cs_edit_')) {
    const isEdit = data.startsWith('cs_edit_');
    const ref = data.replace(isEdit ? 'cs_edit_' : 'cs_set_', '');
    const user = await getUserByTelegramId(userId);
    const userChannels = await getUserChannels(user.id);
    const channelId = contentStructureChannelIdForRef(userChannels, ref);
    const structures = await getContentStructures(user.id);
    const structure = ref === 'd'
      ? (structures.find(s => !s.channel_id) || null)
      : (structures.find(s => s.channel_id === channelId) || null);
    await showContentStructureLanguagePicker(
      callbackQuery.message.chat.id,
      `cs_pick_${ref}`,
      'content_structure',
      `${isEdit ? 'Edit' : 'Set'} Content Structure Language`,
      structure?.target_lang || 'am'
    );
    return;
  }

  // Language selected before setting/editing -> ask for sample post
  if (data.startsWith('cs_pick_')) {
    const parts = data.split('_');
    const lang = parts.pop();
    const ref = parts[2];
    if (!CONTENT_STRUCTURE_LANGUAGES[lang] || !ref) return;
    const user = await getUserByTelegramId(userId);
    const userChannels = await getUserChannels(user.id);
    const channelId = contentStructureChannelIdForRef(userChannels, ref);
    await setPendingChannelAdd(userId, `waiting_content_structure_${lang}`, channelId || 'default');
    const channel = contentStructureChannelForRef(userChannels, ref);
    const label = channel ? (channel.channel_name || channel.channel_id) : 'Default / All channels';
    const langName = contentStructureLangName(lang);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `Set Content Structure — ${label}\n\nLanguage: <b>${langName}</b>\n\nPlease send a sample post that represents your desired format and style.\n\nThis can include:\n- Your title format\n- How you structure your content\n- Any special formatting you use\n- Your tone and style`,
      parse_mode: 'HTML'
    });
    return;
  }

  // Change language for an existing channel/default structure
  if (data.startsWith('cs_clang_')) {
    const ref = data.replace('cs_clang_', '');
    const user = await getUserByTelegramId(userId);
    const userChannels = await getUserChannels(user.id);
    const channelId = contentStructureChannelIdForRef(userChannels, ref);
    const structures = await getContentStructures(user.id);
    const structure = ref === 'd'
      ? (structures.find(s => !s.channel_id) || null)
      : (structures.find(s => s.channel_id === channelId) || null);
    if (!structure) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'No content structure is set for this channel yet. Set the structure first, then choose its language.',
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'content_structure' }]] }
      });
      return;
    }
    await showContentStructureLanguagePicker(callbackQuery.message.chat.id, `cs_cset_${ref}`, 'content_structure', 'Change Content Structure Language', structure.target_lang || 'am', callbackQuery);
    return;
  }

  if (data.startsWith('cs_cset_')) {
    const parts = data.split('_');
    const lang = parts.pop();
    const ref = parts[2];
    if (!CONTENT_STRUCTURE_LANGUAGES[lang] || !ref) return;
    const user = await getUserByTelegramId(userId);
    const userChannels = await getUserChannels(user.id);
    const channelId = contentStructureChannelIdForRef(userChannels, ref);
    const structures = await getContentStructures(user.id);
    const structure = ref === 'd'
      ? (structures.find(s => !s.channel_id) || null)
      : (structures.find(s => s.channel_id === channelId) || null);
    if (!structure) return;
    await saveContentStructure(user.id, structure.structure_template, lang, channelId);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `✅ Content structure language updated to <b>${contentStructureLangName(lang)}</b>.`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Back to Content Structure', callback_data: 'content_structure' }],
          [{ text: 'Settings', callback_data: 'settings' }]
        ]
      }
    });
    return;
  }

  // Delete one channel/default content structure
  if (data.startsWith('cs_del_')) {
    const ref = data.replace('cs_del_', '');
    const user = await getUserByTelegramId(userId);
    const userChannels = await getUserChannels(user.id);
    const channelId = contentStructureChannelIdForRef(userChannels, ref);
    await deleteContentStructure(user.id, channelId);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: '✅ Content structure deleted for this channel.',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Back to Content Structure', callback_data: 'content_structure' }],
          [{ text: 'Settings', callback_data: 'settings' }]
        ]
      }
    });
    return;
  }

  // Handle auto post button — lists all news auto-post schedules
  if (data === 'auto_post') {
    const user = await getUserByTelegramId(userId);
    const autoPostSchedules = await getAutoPostSchedules(user.id, 'news');
    const userChannels = await getUserChannels(user.id);
    const isOwner = userId === OWNER_CHAT_ID;

    if (autoPostSchedules.length > 0) {
      const keyboard = [
        [{ text: '➕ Add Auto Post', callback_data: 'ap_add' }]
      ];
      for (const s of autoPostSchedules) {
        const channel = userChannels.find(c => c.channel_id === s.channel_id);
        const channelName = channel ? channel.channel_name || channel.channel_id : s.channel_id;
        const intervalText = formatIntervalDisplay(s.interval_hours);
        const statusText = !s.target_lang ? 'Setup incomplete' : (s.is_active === 1 ? 'Active' : 'Paused');
        keyboard.push([
          { text: `📢 ${channelName} • ${intervalText} • ${statusText}`, callback_data: `ap_view_${s.id}` }
        ]);
        keyboard.push([
          { text: s.is_active === 1 ? '⏸️ Pause' : '▶️ Resume', callback_data: `ap_tgl_${s.id}` },
          { text: '⏱️ Interval', callback_data: `ap_ivl_${s.id}` },
          { text: '📢 Channel', callback_data: `ap_ch_${s.id}` }
        ]);
        keyboard.push([
          { text: '📡 Platforms', callback_data: `ap_plat_${s.id}` },
          { text: '🌐 Language', callback_data: `ap_lang_${s.id}` },
          { text: '🗑️ Delete', callback_data: `ap_del_${s.id}` }
        ]);
      }
      keyboard.push([{ text: '« Back to Settings', callback_data: 'settings' }]);

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `📰 <b>Auto Post Schedules</b>\n\nYou have <b>${autoPostSchedules.length}</b> auto post schedule${autoPostSchedules.length === 1 ? '' : 's'}. Add more to post news to multiple channels, or manage each schedule below.`,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: keyboard }
      });
    } else {
      if (userChannels.length === 0) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: `Auto Post\n\nYou need to add a channel first before setting up auto post.`,
          reply_markup: {
            inline_keyboard: [
              [
                { text: 'Add Channel', callback_data: 'add_channel' }
              ],
              [
                { text: 'Back', callback_data: 'settings' }
              ]
            ]
          }
        });
      } else {
        await showAutoPostAddChannelPicker(callbackQuery.message.chat.id, userId, callbackQuery);
      }
    }
    return;
  }

  // User chose to select channel for new auto post setup
  if (data === 'ap_sel_chn') {
    const user = await getUserByTelegramId(userId);
    const userChannels = await getUserChannels(user.id);
    if (userChannels.length === 0) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `📢 <b>Select Channel for Auto Post</b>\n\nYou need to add a channel first.`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '➕ Add Channel', callback_data: 'add_channel' }],
            [{ text: 'Back', callback_data: 'settings' }]
          ]
        }
      });
      return;
    }
    await showAutoPostAddChannelPicker(callbackQuery.message.chat.id, userId, callbackQuery);
    return;
  }

  // User chose a channel for new auto post setup -> show intervals for this channel
  if (data.startsWith('ap_pick_chn_')) {
    const channelId = data.replace('ap_pick_chn_', '');
    await showAutoPostIntervalPicker(callbackQuery.message.chat.id, channelId, false, callbackQuery);
    return;
  }

  // User wants to change channel on existing schedule
  if (data === 'ap_sel_chn_edit') {
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostSchedule(user.id, 'news');
    const userChannels = await getUserChannels(user.id);

    let keyboard = [];
    for (const channel of userChannels) {
      const cName = channel.channel_name || channel.channel_id;
      const isCurrent = schedule && schedule.channel_id === channel.channel_id;
      keyboard.push([
        { text: `${isCurrent ? '✅ ' : '📢 '}${cName}`, callback_data: `ap_set_chn_${channel.channel_id}` }
      ]);
    }
    keyboard.push([{ text: '➕ Add Channel', callback_data: 'add_channel' }]);
    keyboard.push([{ text: '« Back', callback_data: 'auto_post' }]);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `📢 <b>Change Auto Post Channel</b>\n\nSelect which channel this auto-post schedule should post to:`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: keyboard
      }
    });
    return;
  }

  // Set new channel on existing auto post schedule
  if (data.startsWith('ap_set_chn_')) {
    const channelId = data.replace('ap_set_chn_', '');
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostSchedule(user.id, 'news');
    if (schedule) {
      await updateAutoPostSchedule(schedule.id, channelId, undefined, true);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✅ Channel updated to <code>${channelId}</code>!`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Back to Auto Post', callback_data: 'auto_post' }]
          ]
        }
      });
    }
    return;
  }

  // Handle custom auto post interval setup prompt
  if (data.startsWith('custom_auto_post_setup_')) {
    const channelId = data.replace('custom_auto_post_setup_', '');
    await setPendingChannelAdd(userId, `waiting_custom_autopost_setup_${channelId}`);

    const guideText = `⏱️ <b>Custom Auto Post Interval</b>\n\n` +
      `Channel: <code>${channelId}</code>\n\n` +
      `Please reply with your desired posting interval.\n\n` +
      `<b>How to format your time:</b>\n` +
      `• <b>Seconds (Testing):</b> <code>5s</code>, <code>5 sec</code>, or <code>10 seconds</code>\n` +
      `• <b>Minutes:</b> <code>30m</code>, <code>45 min</code>, or <code>90 minutes</code>\n` +
      `• <b>Hours:</b> <code>1h</code>, <code>2hr</code>, <code>4 hours</code>, or <code>1.5h</code>\n` +
      `• <b>Plain numbers:</b> treated as hours (e.g. <code>2</code> = 2 hours)\n\n` +
      `<i>Type 'cancel' anytime to abort.</i>`;

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: guideText,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Cancel', callback_data: 'auto_post' }]
        ]
      }
    });
    return;
  }

  // Handle custom auto post interval update prompt
  if (data.startsWith('custom_auto_post_update_')) {
    const channelId = data.replace('custom_auto_post_update_', '');
    await setPendingChannelAdd(userId, `waiting_custom_autopost_update_${channelId}`);

    const guideText = `⏱️ <b>Custom Auto Post Interval</b>\n\n` +
      `Channel: <code>${channelId}</code>\n\n` +
      `Please reply with your desired posting interval.\n\n` +
      `<b>How to format your time:</b>\n` +
      `• <b>Seconds (Testing):</b> <code>5s</code>, <code>5 sec</code>, or <code>10 seconds</code>\n` +
      `• <b>Minutes:</b> <code>30m</code>, <code>45 min</code>, or <code>90 minutes</code>\n` +
      `• <b>Hours:</b> <code>1h</code>, <code>2hr</code>, <code>4 hours</code>, or <code>1.5h</code>\n` +
      `• <b>Plain numbers:</b> treated as hours (e.g. <code>2</code> = 2 hours)\n\n` +
      `<i>Type 'cancel' anytime to abort.</i>`;

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: guideText,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Cancel', callback_data: 'auto_post' }]
        ]
      }
    });
    return;
  }

  // Direct change of platform from Auto Post settings
  if (data === 'edit_auto_post_platform' || data.startsWith('edit_auto_post_platform_')) {
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostSchedule(user.id, 'news');
    if (data === 'edit_auto_post_platform' && schedule) {
      await showAutoPostCategoryPicker(callbackQuery.message.chat.id, schedule.channel_id, schedule.interval_hours, true, callbackQuery);
      return;
    }
    const raw = data.replace('edit_auto_post_platform_', '');
    const lastUnder = raw.lastIndexOf('_');
    const channelId = lastUnder !== -1 ? raw.substring(0, lastUnder) : (schedule ? schedule.channel_id : raw);
    const intervalHours = lastUnder !== -1 ? parseFloat(raw.substring(lastUnder + 1)) : (schedule ? schedule.interval_hours : 2);
    await showAutoPostCategoryPicker(callbackQuery.message.chat.id, channelId, intervalHours, true, callbackQuery);
    return;
  }

  // Direct change of language from Auto Post settings
  if (data === 'edit_auto_post_lang' || data.startsWith('edit_auto_post_lang_')) {
    await showAutoPostLanguagePicker(callbackQuery.message.chat.id, true, callbackQuery);
    return;
  }

  // Handle setup auto post -> forward to platform category picker
  if (data.startsWith('setup_auto_post_')) {
    const raw = data.replace('setup_auto_post_', '');
    const lastUnder = raw.lastIndexOf('_');
    const channelId = lastUnder !== -1 ? raw.substring(0, lastUnder) : raw;
    const intervalHours = lastUnder !== -1 ? parseFloat(raw.substring(lastUnder + 1)) : 2;
    await showAutoPostCategoryPicker(callbackQuery.message.chat.id, channelId, intervalHours, false, callbackQuery);
    return;
  }

  // Handle update auto post -> forward to platform category picker
  if (data.startsWith('update_auto_post_')) {
    const raw = data.replace('update_auto_post_', '');
    const lastUnder = raw.lastIndexOf('_');
    const channelId = lastUnder !== -1 ? raw.substring(0, lastUnder) : raw;
    const intervalHours = lastUnder !== -1 ? parseFloat(raw.substring(lastUnder + 1)) : 2;
    await showAutoPostCategoryPicker(callbackQuery.message.chat.id, channelId, intervalHours, true, callbackQuery);
    return;
  }

  // Back button from platform picker to category picker
  if (data.startsWith('ap_st_back_') || data.startsWith('ap_up_back_')) {
    const isUpdate = data.startsWith('ap_up_back_');
    const raw = data.replace(isUpdate ? 'ap_up_back_' : 'ap_st_back_', '');
    const lastUnder = raw.lastIndexOf('_');
    const channelId = lastUnder !== -1 ? raw.substring(0, lastUnder) : raw;
    const intervalHours = lastUnder !== -1 ? parseFloat(raw.substring(lastUnder + 1)) : 2;
    await showAutoPostCategoryPicker(callbackQuery.message.chat.id, channelId, intervalHours, isUpdate, callbackQuery);
    return;
  }

  // Category selected during setup or update -> show platforms
  if (data.startsWith('ap_st_cat_') || data.startsWith('ap_up_cat_')) {
    const isUpdate = data.startsWith('ap_up_cat_');
    const prefix = isUpdate ? 'ap_up_cat_' : 'ap_st_cat_';
    const raw = data.replace(prefix, '');
    const parts = raw.split('_');
    const catId = parts.pop();
    const intervalHours = parseFloat(parts.pop()) || 2;
    const channelId = parts.join('_');
    await showAutoPostPlatformPicker(callbackQuery.message.chat.id, userId, channelId, intervalHours, catId, isUpdate, callbackQuery);
    return;
  }

  // Handle Repetitive Content selection (setup or update)
  if (data.startsWith('ap_st_rep_') || data.startsWith('ap_up_rep_') || data.startsWith('edit_rep_content_')) {
    const isUpdate = data.startsWith('ap_up_rep_') || data.startsWith('edit_rep_content_');
    let cleanPrefix = 'ap_st_rep_';
    if (data.startsWith('edit_rep_content_')) {
      cleanPrefix = 'edit_rep_content_';
    } else if (data.startsWith('ap_up_rep_')) {
      cleanPrefix = 'ap_up_rep_';
    }
    const raw = data.replace(cleanPrefix, '');
    const lastUnder = raw.lastIndexOf('_');
    const channelId = lastUnder !== -1 ? raw.substring(0, lastUnder) : raw;
    const intervalHours = lastUnder !== -1 ? parseFloat(raw.substring(lastUnder + 1)) : 2;

    const stateKey = isUpdate
      ? `waiting_rep_content_update_${channelId}_${intervalHours}`
      : `waiting_rep_content_setup_${channelId}_${intervalHours}`;

    await setPendingChannelAdd(userId, stateKey);

    const intervalText = formatIntervalDisplay(intervalHours);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `🔁 <b>Setup Repetitive Auto Post Content</b>\n\nChannel: <code>${channelId}</code>\nInterval: <b>Every ${intervalText}</b>\n\nPlease send the exact message or announcement text you want the bot to post repetitively based on this interval.\n\n<i>You can include emojis, custom formatting, and links. Send 'cancel' to abort.</i>`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Cancel', callback_data: 'auto_post' }]
        ]
      }
    });
    return;
  }

  // Platform selected for setup -> forward to Language picker
  if (data.startsWith('ap_st_plat_')) {
    const raw = data.replace('ap_st_plat_', '');
    const parts = raw.split('_');
    const intervalIdx = parts.findIndex(p => !isNaN(Number(p)) && Number(p) > 0 && !p.startsWith('-'));
    let channelId, intervalHours, platformId;
    if (intervalIdx !== -1) {
      channelId = parts.slice(0, intervalIdx).join('_');
      intervalHours = parseFloat(parts[intervalIdx]);
      platformId = parts.slice(intervalIdx + 1).join('_');
    } else {
      channelId = parts[0];
      intervalHours = parseFloat(parts[1]) || 2;
      platformId = parts.slice(2).join('_');
    }
    const user = await getUserByTelegramId(userId);
    let schedule = await getAutoPostSchedule(user.id, 'news');
    if (schedule) {
      await updateAutoPostSchedule(schedule.id, channelId, intervalHours, undefined, platformId, undefined, 'news');
    } else {
      schedule = await createAutoPostSchedule(user.id, channelId, intervalHours, platformId, null, 'news', null);
      await updateAutoPostSchedule(schedule.id, undefined, undefined, false);
    }
    await showAutoPostLanguagePicker(callbackQuery.message.chat.id, false, callbackQuery);
    return;
  }

  // Platform selected for update -> forward to Language picker
  if (data.startsWith('ap_up_plat_')) {
    const raw = data.replace('ap_up_plat_', '');
    const parts = raw.split('_');
    const intervalIdx = parts.findIndex(p => !isNaN(Number(p)) && Number(p) > 0 && !p.startsWith('-'));
    let channelId, intervalHours, platformId;
    if (intervalIdx !== -1) {
      channelId = parts.slice(0, intervalIdx).join('_');
      intervalHours = parseFloat(parts[intervalIdx]);
      platformId = parts.slice(intervalIdx + 1).join('_');
    } else {
      channelId = parts[0];
      intervalHours = parseFloat(parts[1]) || 2;
      platformId = parts.slice(2).join('_');
    }
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostSchedule(user.id, 'news');
    if (schedule) {
      await updateAutoPostSchedule(schedule.id, channelId, intervalHours, undefined, platformId, undefined, 'news');
    }
    await showAutoPostLanguagePicker(callbackQuery.message.chat.id, true, callbackQuery);
    return;
  }

  // Language selected for setup -> save schedule
  if (data.startsWith('ap_st_lang_')) {
    const raw = data.replace('ap_st_lang_', '');
    const parts = raw.split('_');
    const targetLang = parts.pop();
    const intervalIdx = parts.findIndex(p => !isNaN(Number(p)) && Number(p) > 0 && !p.startsWith('-'));
    let channelId, intervalHours, platformId;
    if (intervalIdx !== -1) {
      channelId = parts.slice(0, intervalIdx).join('_');
      intervalHours = parseFloat(parts[intervalIdx]);
      platformId = parts.slice(intervalIdx + 1).join('_');
    } else {
      channelId = parts[0];
      intervalHours = parseFloat(parts[1]) || 2;
      platformId = parts.slice(2).join('_');
    }

    const user = await getUserByTelegramId(userId);
    const existingSchedule = await getAutoPostSchedule(user.id, 'news');
    if (existingSchedule) {
      await updateAutoPostSchedule(existingSchedule.id, channelId, intervalHours, true, platformId, targetLang, 'news');
    } else {
      await createAutoPostSchedule(user.id, channelId, intervalHours, platformId, targetLang, 'news');
    }

    const intervalText = formatIntervalDisplay(intervalHours);
    const platformObj = getPlatformById(platformId);
    const platformName = platformObj ? platformObj.name : platformId;
    let langName = 'Amharic';
    if (targetLang === 'ti') langName = 'Tigrinya';
    else if (targetLang === 'om') langName = 'Afaan Oromo';
    else if (targetLang === 'en') langName = 'English (Original)';

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `✅ <b>Auto post enabled!</b>\n\nChannel: <code>${channelId}</code>\nPlatform Source: <b>${platformName}</b>\nLanguage: <b>${langName}</b>\nInterval: Every ${intervalText}\n\nThe bot will automatically generate, translate, and post content based on your schedule.`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Back to Settings', callback_data: 'settings' }]
        ]
      }
    });
    return;
  }

  // Language selected for update -> update schedule
  if (data.startsWith('ap_up_lang_')) {
    const raw = data.replace('ap_up_lang_', '');
    const parts = raw.split('_');
    const targetLang = parts.pop();
    const intervalIdx = parts.findIndex(p => !isNaN(Number(p)) && Number(p) > 0 && !p.startsWith('-'));
    let channelId, intervalHours, platformId;
    if (intervalIdx !== -1) {
      channelId = parts.slice(0, intervalIdx).join('_');
      intervalHours = parseFloat(parts[intervalIdx]);
      platformId = parts.slice(intervalIdx + 1).join('_');
    } else {
      channelId = parts[0];
      intervalHours = parseFloat(parts[1]) || 2;
      platformId = parts.slice(2).join('_');
    }

    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostSchedule(user.id, 'news');
    if (schedule) {
      await updateAutoPostSchedule(schedule.id, channelId, intervalHours, true, platformId, targetLang, 'news');

      const intervalText = formatIntervalDisplay(intervalHours);
      const platformObj = getPlatformById(platformId);
      const platformName = platformObj ? platformObj.name : platformId;
      let langName = 'Amharic';
      if (targetLang === 'ti') langName = 'Tigrinya';
      else if (targetLang === 'om') langName = 'Afaan Oromo';
      else if (targetLang === 'en') langName = 'English (Original)';

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✅ <b>Auto post schedule updated!</b>\n\nChannel: <code>${channelId}</code>\nPlatform Source: <b>${platformName}</b>\nLanguage: <b>${langName}</b>\nInterval: Every ${intervalText}`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Back to Auto Post', callback_data: 'auto_post' }]
          ]
        }
      });
    }
    return;
  }

  // Toggle a platform selection in the multi-source auto post picker
  if (data.startsWith('ap_ptog_')) {
    const raw = data.replace('ap_ptog_', '');
    const parts = raw.split(':');
    const user = await getUserByTelegramId(userId);

    // Schedule-scoped format: ap_ptog_<sid>:<catId>:<platformId>
    if (parts.length >= 3) {
      const sid = parseInt(parts[0], 10);
      const catId = parts[1];
      const platformId = parts.slice(2).join(':');
      const schedule = await getAutoPostScheduleById(sid);
      if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news' && platformId) {
        const selected = parseAutoPostPlatforms(schedule.source_platform);
        const idx = selected.indexOf(platformId);
        if (idx >= 0) selected.splice(idx, 1);
        else selected.push(platformId);
        await updateAutoPostSchedule(schedule.id, undefined, undefined, undefined, serializeAutoPostPlatforms(selected), undefined, 'news');
        const refreshed = await getAutoPostScheduleById(sid);
        await showSchedulePlatformPicker(callbackQuery.message.chat.id, userId, refreshed, catId, callbackQuery);
      }
      return;
    }

    // Legacy format: ap_ptog_<catId>:<platformId> -> first news schedule
    const sepIdx = raw.indexOf(':');
    const catId = sepIdx !== -1 ? raw.substring(0, sepIdx) : raw;
    const platformId = sepIdx !== -1 ? raw.substring(sepIdx + 1) : raw;

    const schedule = await getAutoPostSchedule(user.id, 'news');
    if (schedule && platformId) {
      const selected = parseAutoPostPlatforms(schedule.source_platform);
      const idx = selected.indexOf(platformId);
      if (idx >= 0) selected.splice(idx, 1);
      else selected.push(platformId);
      await updateAutoPostSchedule(schedule.id, undefined, undefined, undefined, serializeAutoPostPlatforms(selected), undefined, 'news');
      await showAutoPostPlatformPicker(callbackQuery.message.chat.id, userId, schedule.channel_id, schedule.interval_hours, catId, !!schedule.target_lang, callbackQuery);
    }
    return;
  }

  // Done selecting platforms -> forward to Language picker
  if (data === 'ap_pdone' || data.startsWith('ap_pdone_')) {
    const user = await getUserByTelegramId(userId);
    let schedule = null;
    let scoped = false;
    if (data.startsWith('ap_pdone_')) {
      const sid = parseInt(data.replace('ap_pdone_', ''), 10);
      schedule = await getAutoPostScheduleById(sid);
      scoped = !!schedule;
    } else {
      schedule = await getAutoPostSchedule(user.id, 'news');
    }
    if (schedule && (!scoped || (schedule.user_id === user.id && schedule.post_mode === 'news'))) {
      const count = parseAutoPostPlatforms(schedule.source_platform).length;
      if (count === 0) {
        await api.answerCallbackQuery({
          callback_query_id: callbackQuery.id,
          text: 'Please select at least one platform first',
          show_alert: true
        });
        return;
      }
      if (scoped) {
        await showScheduleLanguagePicker(callbackQuery.message.chat.id, schedule, callbackQuery);
      } else {
        await showAutoPostLanguagePicker(callbackQuery.message.chat.id, !!schedule.target_lang, callbackQuery);
      }
    }
    return;
  }

  // Language selected via the schedule-driven picker -> save/finalize schedule
  if (data.startsWith('ap_nlang_')) {
    const rawLang = data.replace('ap_nlang_', '');
    const langParts = rawLang.split(':');
    const user = await getUserByTelegramId(userId);
    let schedule = null;
    let targetLang = rawLang;
    let scoped = false;
    if (langParts.length === 2) {
      const sid = parseInt(langParts[0], 10);
      schedule = await getAutoPostScheduleById(sid);
      targetLang = langParts[1];
      scoped = !!schedule;
    } else {
      schedule = await getAutoPostSchedule(user.id, 'news');
    }
    if (!schedule || (scoped && (schedule.user_id !== user.id || schedule.post_mode !== 'news'))) return;

    const platforms = parseAutoPostPlatforms(schedule.source_platform);
    const sourcePlatform = platforms.length > 0 ? serializeAutoPostPlatforms(platforms) : null;
    const completingSetup = !schedule.target_lang;

    await updateAutoPostSchedule(
      schedule.id,
      undefined,
      undefined,
      completingSetup ? true : schedule.is_active === 1 ? true : schedule.is_active,
      sourcePlatform,
      targetLang,
      'news'
    );

    const customs = platforms.some(id => id.startsWith('custom_')) ? await getCustomSources(user.id) : [];
    const platformName = platforms.length > 0
      ? platforms.map(pid => {
          if (pid.startsWith('custom_')) {
            const customId = parseInt(pid.replace('custom_', ''), 10);
            const match = customs.find(c => c.id === customId);
            return match ? `⭐ ${match.source_name}` : pid;
          }
          const match = getPlatformById(pid);
          return match ? match.name : pid;
        }).join(' + ')
      : 'General News (TechCrunch)';

    const intervalText = formatIntervalDisplay(schedule.interval_hours);
    let langName = 'Amharic';
    if (targetLang === 'ti') langName = 'Tigrinya';
    else if (targetLang === 'om') langName = 'Afaan Oromo';
    else if (targetLang === 'en') langName = 'English (Original)';

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `✅ <b>Auto post ${completingSetup ? 'enabled' : 'updated'}!</b>\n\nChannel: <code>${schedule.channel_id}</code>\nPlatform Source: <b>${platformName}</b>\nLanguage: <b>${langName}</b>\nInterval: Every ${intervalText}\n\nThe bot will automatically generate, translate, and post content based on your schedule.`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Back to Auto Post', callback_data: 'auto_post' }]
        ]
      }
    });
    return;
  }

  // Cancel platform selection — removes unfinished setup drafts only
  if (data === 'ap_cancel') {
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostSchedule(user.id, 'news');
    if (schedule && !schedule.target_lang) {
      await deleteAutoPostSchedule(schedule.id);
    }
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Auto post setup cancelled.',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Back to Settings', callback_data: 'settings' }]
        ]
      }
    });
    return;
  }

  // ---- Multi-channel auto post: schedule-scoped handlers ----

  // Add another auto post schedule -> channel picker
  if (data === 'ap_add') {
    await showAutoPostAddChannelPicker(callbackQuery.message.chat.id, userId, callbackQuery);
    return;
  }

  // Toggle a channel in the multi-select "Add Auto Post" picker.
  // Draft schedules (news, no target_lang) are the selection state.
  if (data.startsWith('ap_nch_')) {
    const channelId = data.replace('ap_nch_', '');
    const user = await getUserByTelegramId(userId);
    const schedules = await getAutoPostSchedules(user.id, 'news');
    const existing = schedules.find(s => !s.target_lang && s.channel_id === channelId);
    if (existing) {
      await deleteAutoPostSchedule(existing.id);
    } else if (schedules.some(s => s.channel_id === channelId)) {
      // Channel already has a configured auto post — don't create a duplicate
      await api.answerCallbackQuery({
        callback_query_id: callbackQuery.id,
        text: 'This channel already has an auto post schedule',
        show_alert: true
      });
      return;
    } else {
      const schedule = await createAutoPostSchedule(user.id, channelId, 2, null, null, 'news', null);
      await updateAutoPostSchedule(schedule.id, undefined, undefined, false);
    }
    await showAutoPostAddChannelPicker(callbackQuery.message.chat.id, userId, callbackQuery);
    return;
  }

  // Done selecting channels -> interval picker (applies to all drafts)
  if (data === 'ap_ndone') {
    const user = await getUserByTelegramId(userId);
    const drafts = (await getAutoPostSchedules(user.id, 'news')).filter(s => !s.target_lang);
    if (drafts.length === 0) {
      await api.answerCallbackQuery({
        callback_query_id: callbackQuery.id,
        text: 'Please select at least one channel first',
        show_alert: true
      });
      return;
    }
    await showGroupAutoPostIntervalPicker(callbackQuery.message.chat.id, drafts.length, callbackQuery);
    return;
  }

  // Preset interval for the group -> apply to all draft schedules
  if (data.startsWith('ap_givl_')) {
    const intervalHours = parseFloat(data.replace('ap_givl_', ''));
    const user = await getUserByTelegramId(userId);
    const drafts = (await getAutoPostSchedules(user.id, 'news')).filter(s => !s.target_lang);
    if (drafts.length > 0 && intervalHours > 0) {
      for (const d of drafts) {
        await updateAutoPostSchedule(d.id, undefined, intervalHours, undefined);
      }
      await showGroupCategoryPicker(callbackQuery.message.chat.id, drafts.length, callbackQuery);
    }
    return;
  }

  // Custom interval for the group -> prompt for time input
  if (data === 'ap_gci') {
    await setPendingChannelAdd(userId, 'waiting_groupautopost');
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `⏱️ <b>Custom Auto Post Interval</b>\n\nPlease reply with your desired posting interval — it will apply to all selected channels.\n\n<b>How to format your time:</b>\n• <b>Seconds (Testing):</b> <code>5s</code>, <code>10 seconds</code>\n• <b>Minutes:</b> <code>30m</code>, <code>90 minutes</code>\n• <b>Hours:</b> <code>1h</code>, <code>2hr</code>, <code>4 hours</code>, or <code>1.5h</code>\n• <b>Plain numbers:</b> treated as hours (e.g. <code>2</code> = 2 hours)\n\n<i>Type 'cancel' anytime to abort.</i>`,
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: 'Cancel', callback_data: 'auto_post' }]] }
    });
    return;
  }

  // Category picked for the group -> platform picker
  if (data.startsWith('ap_gcat_')) {
    const catId = data.replace('ap_gcat_', '');
    const user = await getUserByTelegramId(userId);
    const drafts = (await getAutoPostSchedules(user.id, 'news')).filter(s => !s.target_lang);
    if (drafts.length === 0) return;
    const selectedIds = parseAutoPostPlatforms(drafts[0].source_platform);
    await showGroupPlatformPicker(callbackQuery.message.chat.id, userId, catId, selectedIds, callbackQuery);
    return;
  }

  // Toggle a platform across ALL draft schedules
  if (data.startsWith('ap_gtog_')) {
    const raw = data.replace('ap_gtog_', '');
    const sepIdx = raw.indexOf(':');
    const catId = raw.substring(0, sepIdx);
    const platformId = raw.substring(sepIdx + 1);
    const user = await getUserByTelegramId(userId);
    const drafts = (await getAutoPostSchedules(user.id, 'news')).filter(s => !s.target_lang);
    if (drafts.length === 0 || !platformId) return;
    for (const d of drafts) {
      const selected = parseAutoPostPlatforms(d.source_platform);
      const idx = selected.indexOf(platformId);
      if (idx >= 0) selected.splice(idx, 1);
      else selected.push(platformId);
      await updateAutoPostSchedule(d.id, undefined, undefined, undefined, serializeAutoPostPlatforms(selected), undefined, 'news');
    }
    const refreshed = (await getAutoPostSchedules(user.id, 'news')).filter(s => !s.target_lang);
    const selectedIds = refreshed.length > 0 ? parseAutoPostPlatforms(refreshed[0].source_platform) : [];
    await showGroupPlatformPicker(callbackQuery.message.chat.id, userId, catId, selectedIds, callbackQuery);
    return;
  }

  // Done selecting group platforms -> language picker
  if (data === 'ap_gpdone') {
    const user = await getUserByTelegramId(userId);
    const drafts = (await getAutoPostSchedules(user.id, 'news')).filter(s => !s.target_lang);
    if (drafts.length === 0) return;
    const empty = drafts.find(d => parseAutoPostPlatforms(d.source_platform).length === 0);
    if (empty) {
      await api.answerCallbackQuery({
        callback_query_id: callbackQuery.id,
        text: 'Please select at least one platform first',
        show_alert: true
      });
      return;
    }
    await showGroupLanguagePicker(callbackQuery.message.chat.id, drafts.length, callbackQuery);
    return;
  }

  // Language picked for the group -> finalize all draft schedules
  if (data.startsWith('ap_glang_')) {
    const targetLang = data.replace('ap_glang_', '');
    const user = await getUserByTelegramId(userId);
    const drafts = (await getAutoPostSchedules(user.id, 'news')).filter(s => !s.target_lang);
    if (drafts.length === 0) return;

    const channelNames = [];
    for (const d of drafts) {
      const platforms = parseAutoPostPlatforms(d.source_platform);
      const sourcePlatform = platforms.length > 0 ? serializeAutoPostPlatforms(platforms) : null;
      await updateAutoPostSchedule(d.id, undefined, undefined, true, sourcePlatform, targetLang, 'news');
      channelNames.push(d.channel_id);
    }

    let langName = 'Amharic';
    if (targetLang === 'ti') langName = 'Tigrinya';
    else if (targetLang === 'om') langName = 'Afaan Oromo';
    else if (targetLang === 'en') langName = 'English (Original)';

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `✅ <b>Auto post enabled on ${drafts.length} channel${drafts.length === 1 ? '' : 's'}!</b>\n\n${channelNames.map(c => `📢 <code>${c}</code>`).join('\n')}\n\nLanguage: <b>${langName}</b>\n\nEach channel now has its own auto post schedule running on the selected interval.`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Back to Auto Post', callback_data: 'auto_post' }]
        ]
      }
    });
    return;
  }

  // Back from group platform picker to group category picker
  if (data === 'ap_gcatback') {
    const user = await getUserByTelegramId(userId);
    const drafts = (await getAutoPostSchedules(user.id, 'news')).filter(s => !s.target_lang);
    await showGroupCategoryPicker(callbackQuery.message.chat.id, drafts.length, callbackQuery);
    return;
  }

  // Cancel group setup — removes all draft schedules
  if (data === 'ap_gcancel') {
    const user = await getUserByTelegramId(userId);
    const drafts = (await getAutoPostSchedules(user.id, 'news')).filter(s => !s.target_lang);
    for (const d of drafts) {
      await deleteAutoPostSchedule(d.id);
    }
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Auto post setup cancelled.',
      reply_markup: { inline_keyboard: [[{ text: 'Back to Auto Post', callback_data: 'auto_post' }]] }
    });
    return;
  }

  // Category picked for a specific schedule -> platform picker
  if (data.startsWith('ap_cat_')) {
    const raw = data.replace('ap_cat_', '');
    const sepIdx = raw.indexOf(':');
    const sid = parseInt(raw.substring(0, sepIdx), 10);
    const catId = raw.substring(sepIdx + 1);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news') {
      await showSchedulePlatformPicker(callbackQuery.message.chat.id, userId, schedule, catId, callbackQuery);
    }
    return;
  }

  // Back from platform picker to category picker (schedule-scoped)
  if (data.startsWith('ap_bcat_')) {
    const sid = parseInt(data.replace('ap_bcat_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id) {
      await showScheduleCategoryPicker(callbackQuery.message.chat.id, schedule, callbackQuery);
    }
    return;
  }

  // Cancel platform selection for a schedule — removes unfinished drafts only
  if (data.startsWith('ap_pcx_')) {
    const sid = parseInt(data.replace('ap_pcx_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && !schedule.target_lang) {
      await deleteAutoPostSchedule(schedule.id);
    }
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Auto post setup cancelled.',
      reply_markup: { inline_keyboard: [[{ text: 'Back to Auto Post', callback_data: 'auto_post' }]] }
    });
    return;
  }

  // View a specific auto post schedule's details
  if (data.startsWith('ap_view_')) {
    const sid = parseInt(data.replace('ap_view_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news') {
      const customs = parseAutoPostPlatforms(schedule.source_platform).some(id => id.startsWith('custom_')) ? await getCustomSources(user.id) : [];
      const platformName = parseAutoPostPlatforms(schedule.source_platform).length > 0
        ? parseAutoPostPlatforms(schedule.source_platform).map(pid => {
            if (pid.startsWith('custom_')) {
              const customId = parseInt(pid.replace('custom_', ''), 10);
              const match = customs.find(c => c.id === customId);
              return match ? `⭐ ${match.source_name}` : pid;
            }
            const match = getPlatformById(pid);
            return match ? match.name : pid;
          }).join(' + ')
        : 'General News (TechCrunch)';
      let langName = 'Amharic';
      if (schedule.target_lang === 'ti') langName = 'Tigrinya';
      else if (schedule.target_lang === 'om') langName = 'Afaan Oromo';
      else if (schedule.target_lang === 'en') langName = 'English (Original)';
      const statusText = !schedule.target_lang ? 'Setup incomplete' : (schedule.is_active === 1 ? 'Active' : 'Paused');
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `📰 <b>Auto Post Schedule #${schedule.id}</b>\n\n<b>Status:</b> ${statusText}\n<b>Channel:</b> <code>${schedule.channel_id}</code>\n<b>Source:</b> <b>${platformName}</b>\n<b>Language:</b> <b>${langName}</b>\n<b>Interval:</b> Every ${formatIntervalDisplay(schedule.interval_hours)}`,
        parse_mode: 'HTML'
      });
    }
    return;
  }

  // Toggle pause/resume for a specific auto post schedule
  if (data.startsWith('ap_tgl_')) {
    const sid = parseInt(data.replace('ap_tgl_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news') {
      const updated = await toggleAutoPostSchedule(schedule.id);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `Auto post schedule #${schedule.id} ${updated.is_active === 1 ? 'resumed' : 'paused'}.`,
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'auto_post' }]] }
      });
    }
    return;
  }

  // Delete a specific auto post schedule
  if (data.startsWith('ap_del_')) {
    const sid = parseInt(data.replace('ap_del_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news') {
      await deleteAutoPostSchedule(schedule.id);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `Auto post schedule #${schedule.id} deleted.`,
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'auto_post' }]] }
      });
    }
    return;
  }

  // Change interval for a specific auto post schedule -> interval picker
  if (data.startsWith('ap_ivl_')) {
    const sid = parseInt(data.replace('ap_ivl_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news') {
      await showScheduleIntervalPicker(callbackQuery.message.chat.id, schedule, callbackQuery);
    }
    return;
  }

  // Preset interval selected for a specific schedule
  if (data.startsWith('ap_sivl_')) {
    const raw = data.replace('ap_sivl_', '');
    const sepIdx = raw.indexOf(':');
    const sid = parseInt(raw.substring(0, sepIdx), 10);
    const intervalHours = parseFloat(raw.substring(sepIdx + 1));
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news' && intervalHours > 0) {
      await updateAutoPostSchedule(schedule.id, undefined, intervalHours, undefined);
      const intervalText = formatIntervalDisplay(intervalHours);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✅ <b>Auto post schedule #${schedule.id} interval updated!</b>\n\nNew interval: Every ${intervalText}`,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'auto_post' }]] }
      });
    }
    return;
  }

  // Custom interval for a specific schedule -> prompt for time input
  if (data.startsWith('ap_sci_')) {
    const sid = parseInt(data.replace('ap_sci_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news') {
      await setPendingChannelAdd(userId, `waiting_apivl_${sid}`);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `⏱️ <b>Custom Auto Post Interval</b>\n\nChannel: <code>${schedule.channel_id}</code>\n\nPlease reply with your desired posting interval.\n\n<b>How to format your time:</b>\n• <b>Seconds (Testing):</b> <code>5s</code>, <code>10 seconds</code>\n• <b>Minutes:</b> <code>30m</code>, <code>90 minutes</code>\n• <b>Hours:</b> <code>1h</code>, <code>2hr</code>, <code>4 hours</code>, or <code>1.5h</code>\n• <b>Plain numbers:</b> treated as hours (e.g. <code>2</code> = 2 hours)\n\n<i>Type 'cancel' anytime to abort.</i>`,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: 'Cancel', callback_data: 'auto_post' }]] }
      });
    }
    return;
  }

  // Change channel for a specific auto post schedule -> channel picker
  if (data.startsWith('ap_ch_')) {
    const sid = parseInt(data.replace('ap_ch_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news') {
      const userChannels = await getUserChannels(user.id);
      const keyboard = userChannels.map(c => [{
        text: `${c.channel_id === schedule.channel_id ? '✅ ' : '📢 '}${c.channel_name || c.channel_id}`,
        callback_data: `ap_cset_${sid}_${c.channel_id}`
      }]);
      keyboard.push([{ text: '« Back', callback_data: 'auto_post' }]);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `📢 <b>Change Channel — Schedule #${sid}</b>\n\nSelect the channel this auto post should publish to:`,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: keyboard }
      });
    }
    return;
  }

  // Set channel for a specific auto post schedule
  if (data.startsWith('ap_cset_')) {
    const raw = data.replace('ap_cset_', '');
    const firstUnder = raw.indexOf('_');
    const sid = parseInt(raw.substring(0, firstUnder), 10);
    const channelId = raw.substring(firstUnder + 1);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news' && channelId) {
      await updateAutoPostSchedule(schedule.id, channelId, undefined, undefined);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✅ Schedule #${schedule.id} channel updated to <code>${channelId}</code>.`,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'auto_post' }]] }
      });
    }
    return;
  }

  // Platforms for a specific schedule -> category picker
  if (data.startsWith('ap_plat_')) {
    const sid = parseInt(data.replace('ap_plat_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news') {
      await showScheduleCategoryPicker(callbackQuery.message.chat.id, schedule, callbackQuery);
    }
    return;
  }

  // Language for a specific schedule -> language picker
  if (data.startsWith('ap_lang_')) {
    const sid = parseInt(data.replace('ap_lang_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(sid);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'news') {
      await showScheduleLanguagePicker(callbackQuery.message.chat.id, schedule, callbackQuery);
    }
    return;
  }

  // Handle toggle auto post
  if (data === 'toggle_auto_post') {
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostSchedule(user.id, 'news');
    if (schedule) {
      const updated = await toggleAutoPostSchedule(schedule.id);
      const statusText = updated.is_active === 1 ? 'Active' : 'Paused';
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `Auto post ${statusText}.`,
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Back', callback_data: 'auto_post' }
            ]
          ]
        }
      });
    }
    return;
  }

  // Handle edit auto post interval
  if (data === 'edit_auto_post') {
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostSchedule(user.id, 'news');

    if (schedule) {
      await showAutoPostIntervalPicker(callbackQuery.message.chat.id, schedule.channel_id, true, callbackQuery);
    }
    return;
  }

  // Handle delete auto post
  if (data === 'delete_auto_post') {
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostSchedule(user.id, 'news');
    if (schedule) {
      await deleteAutoPostSchedule(schedule.id);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `Auto post schedule deleted.`,
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Back', callback_data: 'settings' }
            ]
          ]
        }
      });
    }
    return;
  }

  // Handle Repetitive Task main menu button — lists all repetitive tasks
  if (data === 'repetitive_task') {
    const user = await getUserByTelegramId(userId);
    const repSchedules = await getRepetitiveTaskSchedules(user.id);
    const userChannels = await getUserChannels(user.id);

    if (repSchedules.length === 0) {
      if (userChannels.length === 0) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: `🔁 <b>Repetitive Task</b>\n\nYou need to add a channel first before setting up a repetitive task.`,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [{ text: 'Add Channel', callback_data: 'add_channel' }],
              [{ text: 'Back', callback_data: 'settings' }]
            ]
          }
        });
      } else {
        await showRepChannelPicker(callbackQuery.message.chat.id, userId, callbackQuery);
      }
    } else {
      const keyboard = [
        [{ text: '➕ Add Repetitive Task', callback_data: 'rep_add' }]
      ];
      for (const s of repSchedules) {
        const channel = userChannels.find(c => c.channel_id === s.channel_id);
        const channelName = channel ? channel.channel_name || channel.channel_id : s.channel_id;
        const intervalText = formatIntervalDisplay(s.interval_hours);
        const statusText = s.is_active === 1 ? 'Active' : 'Paused';
        keyboard.push([
          { text: `📢 ${channelName} • ${intervalText} • ${statusText}`, callback_data: `rep_view_${s.id}` }
        ]);
        keyboard.push([
          { text: s.is_active === 1 ? '⏸️ Pause' : '▶️ Resume', callback_data: `rep_toggle_${s.id}` },
          { text: '⏱️ Interval', callback_data: `rep_ivl_${s.id}` },
          { text: '📢 Channel', callback_data: `rep_ch_${s.id}` }
        ]);
        keyboard.push([
          { text: '✏️ Edit Content', callback_data: `rep_edit_${s.id}` },
          { text: '🗑️ Delete', callback_data: `rep_delete_${s.id}` }
        ]);
      }
      keyboard.push([{ text: '« Back to Settings', callback_data: 'settings' }]);

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `🔁 <b>Repetitive Tasks</b>\n\nYou have <b>${repSchedules.length}</b> repetitive task${repSchedules.length === 1 ? '' : 's'}. Tap a task to view its message, or add another task for a different channel/content.`,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: keyboard }
      });
    }
    return;
  }

  // Add another repetitive task -> channel picker
  if (data === 'rep_add') {
    await showRepChannelPicker(callbackQuery.message.chat.id, userId, callbackQuery);
    return;
  }

  // View a repetitive task's stored content
  if (data.startsWith('rep_view_')) {
    const scheduleId = parseInt(data.replace('rep_view_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(scheduleId);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'repetitive') {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `🔁 <b>Repetitive Task #${schedule.id}</b>\n\nChannel: <code>${schedule.channel_id}</code>\nInterval: Every ${formatIntervalDisplay(schedule.interval_hours)}\nStatus: ${schedule.is_active === 1 ? 'Active' : 'Paused'}\n\n<b>Content:</b>\n${schedule.repetitive_content || '(empty)'}`
      });
    }
    return;
  }

  // Toggle pause/resume for a specific repetitive task
  if (data.startsWith('rep_toggle_')) {
    const scheduleId = parseInt(data.replace('rep_toggle_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(scheduleId);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'repetitive') {
      const updated = await toggleAutoPostSchedule(schedule.id);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `Repetitive task #${schedule.id} ${updated.is_active === 1 ? 'resumed' : 'paused'}.`,
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'repetitive_task' }]] }
      });
    }
    return;
  }

  // Delete a specific repetitive task
  if (data.startsWith('rep_delete_')) {
    const scheduleId = parseInt(data.replace('rep_delete_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(scheduleId);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'repetitive') {
      await deleteAutoPostSchedule(schedule.id);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `Repetitive task #${schedule.id} deleted.`,
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'repetitive_task' }]] }
      });
    }
    return;
  }

  // Change interval for a specific repetitive task
  if (data.startsWith('rep_ivl_')) {
    const scheduleId = parseInt(data.replace('rep_ivl_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(scheduleId);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'repetitive') {
      // 'task<id>' in the channel slot lets rep_up_ivl_ target this schedule
      await showRepetitiveIntervalPicker(callbackQuery.message.chat.id, `task${schedule.id}`, true, callbackQuery);
    }
    return;
  }

  // Edit content for a specific repetitive task -> prompt for new text
  if (data.startsWith('rep_edit_')) {
    const scheduleId = parseInt(data.replace('rep_edit_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(scheduleId);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'repetitive') {
      await setPendingChannelAdd(userId, `waiting_rep_edit_${schedule.id}`);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✏️ <b>Edit Repetitive Task #${schedule.id} Content</b>\n\nChannel: <code>${schedule.channel_id}</code>\n\nSend the new message text to post repetitively. Send 'cancel' to abort.`,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: 'Cancel', callback_data: 'repetitive_task' }]] }
      });
    }
    return;
  }

  // Change channel for a specific repetitive task -> channel picker
  if (data.startsWith('rep_ch_')) {
    const scheduleId = parseInt(data.replace('rep_ch_', ''), 10);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(scheduleId);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'repetitive') {
      const userChannels = await getUserChannels(user.id);
      const keyboard = userChannels.map(c => [{
        text: `${c.channel_id === schedule.channel_id ? '✅ ' : '📢 '}${c.channel_name || c.channel_id}`,
        callback_data: `rep_chset_${schedule.id}_${c.channel_id}`
      }]);
      keyboard.push([{ text: '« Back', callback_data: 'repetitive_task' }]);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `📢 <b>Change Channel — Task #${schedule.id}</b>\n\nSelect the channel this repetitive task should post to:`,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: keyboard }
      });
    }
    return;
  }

  // Set channel for a specific repetitive task
  if (data.startsWith('rep_chset_')) {
    const raw = data.replace('rep_chset_', '');
    const firstUnder = raw.indexOf('_');
    const scheduleId = parseInt(raw.substring(0, firstUnder), 10);
    const channelId = raw.substring(firstUnder + 1);
    const user = await getUserByTelegramId(userId);
    const schedule = await getAutoPostScheduleById(scheduleId);
    if (schedule && schedule.user_id === user.id && schedule.post_mode === 'repetitive' && channelId) {
      await updateAutoPostSchedule(schedule.id, channelId, undefined, undefined);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✅ Task #${schedule.id} channel updated to <code>${channelId}</code>.`,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'repetitive_task' }]] }
      });
    }
    return;
  }

  // Repetitive channel picker back/selection
  if (data === 'rep_sel_chn') {
    const user = await getUserByTelegramId(userId);
    const userChannels = await getUserChannels(user.id);
    let keyboard = [];
    for (const channel of userChannels) {
      const cName = channel.channel_name || channel.channel_id;
      keyboard.push([
        { text: `📢 ${cName}`, callback_data: `rep_pick_chn_${channel.channel_id}` }
      ]);
    }
    keyboard.push([{ text: '➕ Add Channel', callback_data: 'add_channel' }]);
    keyboard.push([{ text: 'Back', callback_data: 'settings' }]);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `🔁 <b>Select Channel for Repetitive Task</b>\n\nChoose the channel where you want your repetitive announcement or message posted periodically:`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: keyboard
      }
    });
    return;
  }

  // Selected channel for new repetitive task setup -> show intervals
  if (data.startsWith('rep_pick_chn_')) {
    const channelId = data.replace('rep_pick_chn_', '');
    await showRepetitiveIntervalPicker(callbackQuery.message.chat.id, channelId, false, callbackQuery);
    return;
  }

  // Change channel on existing repetitive task
  if (data === 'rep_sel_chn_edit') {
    const user = await getUserByTelegramId(userId);
    const repSchedule = await getRepetitiveTaskSchedule(user.id);
    const userChannels = await getUserChannels(user.id);

    let keyboard = [];
    for (const channel of userChannels) {
      const cName = channel.channel_name || channel.channel_id;
      const isCurrent = repSchedule && repSchedule.channel_id === channel.channel_id;
      keyboard.push([
        { text: `${isCurrent ? '✅ ' : '📢 '}${cName}`, callback_data: `rep_set_chn_${channel.channel_id}` }
      ]);
    }
    keyboard.push([{ text: '➕ Add Channel', callback_data: 'add_channel' }]);
    keyboard.push([{ text: '« Back', callback_data: 'repetitive_task' }]);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `📢 <b>Change Repetitive Task Channel</b>\n\nSelect which channel this repetitive task should post to:`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: keyboard
      }
    });
    return;
  }

  // Set new channel on existing repetitive task
  if (data.startsWith('rep_set_chn_')) {
    const channelId = data.replace('rep_set_chn_', '');
    const user = await getUserByTelegramId(userId);
    const repSchedule = await getRepetitiveTaskSchedule(user.id);
    if (repSchedule) {
      await updateAutoPostSchedule(repSchedule.id, channelId, undefined, true);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✅ Channel updated to <code>${channelId}</code>!`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Back to Repetitive Task', callback_data: 'repetitive_task' }]
          ]
        }
      });
    }
    return;
  }

  // Preset interval selected for setup or update of repetitive task
  if (data.startsWith('rep_st_ivl_') || data.startsWith('rep_up_ivl_')) {
    const isUpdate = data.startsWith('rep_up_ivl_');
    const prefix = isUpdate ? 'rep_up_ivl_' : 'rep_st_ivl_';
    const raw = data.replace(prefix, '');
    const lastUnder = raw.lastIndexOf('_');
    const channelId = lastUnder !== -1 ? raw.substring(0, lastUnder) : raw;
    const intervalHours = lastUnder !== -1 ? parseFloat(raw.substring(lastUnder + 1)) : 2;

    const user = await getUserByTelegramId(userId);

    // 'task<id>' targets a specific repetitive schedule — update its interval directly
    if (isUpdate && channelId.startsWith('task')) {
      const scheduleId = parseInt(channelId.replace('task', ''), 10);
      const sched = await getAutoPostScheduleById(scheduleId);
      if (sched && sched.user_id === user.id && sched.post_mode === 'repetitive') {
        await updateAutoPostSchedule(sched.id, undefined, intervalHours, true);
        const intervalText = formatIntervalDisplay(intervalHours);
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: `✅ <b>Repetitive task #${sched.id} interval updated!</b>\n\nNew interval: Every ${intervalText}`,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [{ text: 'Back to Repetitive Task', callback_data: 'repetitive_task' }]
            ]
          }
        });
      }
      return;
    }

    const existingRepSchedule = await getRepetitiveTaskSchedule(user.id);

    // If updating interval and content already exists, just update interval
    if (isUpdate && existingRepSchedule && existingRepSchedule.repetitive_content) {
      await updateAutoPostSchedule(existingRepSchedule.id, channelId, intervalHours, true);
      const intervalText = formatIntervalDisplay(intervalHours);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✅ <b>Repetitive task interval updated!</b>\n\nNew interval: Every ${intervalText}`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Back to Repetitive Task', callback_data: 'repetitive_task' }]
          ]
        }
      });
      return;
    }

    // Otherwise prompt for message content
    const stateKey = isUpdate
      ? `waiting_rep_content_update_${channelId}_${intervalHours}`
      : `waiting_rep_content_setup_${channelId}_${intervalHours}`;
    await setPendingChannelAdd(userId, stateKey);

    const intervalText = formatIntervalDisplay(intervalHours);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `🔁 <b>Setup Repetitive Task Content</b>\n\nChannel: <code>${channelId}</code>\nInterval: <b>Every ${intervalText}</b>\n\nPlease send the exact message or announcement text you want the bot to post repetitively based on this interval.\n\n<i>You can include emojis, custom formatting, and links. Send 'cancel' to abort.</i>`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Cancel', callback_data: 'repetitive_task' }]
        ]
      }
    });
    return;
  }

  // Handle custom repetitive interval setup prompt
  if (data.startsWith('custom_rep_task_setup_')) {
    const channelId = data.replace('custom_rep_task_setup_', '');
    await setPendingChannelAdd(userId, `waiting_custom_reptask_setup_${channelId}`);

    const guideText = `⏱️ <b>Custom Repetitive Task Interval</b>\n\n` +
      `Channel: <code>${channelId}</code>\n\n` +
      `Please reply with your desired posting interval.\n\n` +
      `<b>How to format your time:</b>\n` +
      `• <b>Seconds (Testing):</b> <code>5s</code>, <code>5 sec</code>, or <code>10 seconds</code>\n` +
      `• <b>Minutes:</b> <code>30m</code>, <code>45 min</code>, or <code>90 minutes</code>\n` +
      `• <b>Hours:</b> <code>1h</code>, <code>2hr</code>, <code>4 hours</code>, or <code>1.5h</code>\n` +
      `• <b>Plain numbers:</b> treated as hours (e.g. <code>2</code> = 2 hours)\n\n` +
      `<i>Type 'cancel' anytime to abort.</i>`;

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: guideText,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Cancel', callback_data: 'repetitive_task' }]
        ]
      }
    });
    return;
  }

  // Handle custom repetitive interval update prompt
  if (data.startsWith('custom_rep_task_update_')) {
    const channelId = data.replace('custom_rep_task_update_', '');
    await setPendingChannelAdd(userId, `waiting_custom_reptask_update_${channelId}`);

    const guideText = `⏱️ <b>Custom Repetitive Task Interval</b>\n\n` +
      `Channel: <code>${channelId}</code>\n\n` +
      `Please reply with your desired posting interval.\n\n` +
      `<b>How to format your time:</b>\n` +
      `• <b>Seconds (Testing):</b> <code>5s</code>, <code>5 sec</code>, or <code>10 seconds</code>\n` +
      `• <b>Minutes:</b> <code>30m</code>, <code>45 min</code>, or <code>90 minutes</code>\n` +
      `• <b>Hours:</b> <code>1h</code>, <code>2hr</code>, <code>4 hours</code>, or <code>1.5h</code>\n` +
      `• <b>Plain numbers:</b> treated as hours (e.g. <code>2</code> = 2 hours)\n\n` +
      `<i>Type 'cancel' anytime to abort.</i>`;

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: guideText,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Cancel', callback_data: 'repetitive_task' }]
        ]
      }
    });
    return;
  }

  // Handle toggle repetitive task
  if (data === 'toggle_rep_task') {
    const user = await getUserByTelegramId(userId);
    const repSchedule = await getRepetitiveTaskSchedule(user.id);
    if (repSchedule) {
      const updated = await toggleAutoPostSchedule(repSchedule.id);
      const statusText = updated.is_active === 1 ? 'Active' : 'Paused';
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `Repetitive task ${statusText}.`,
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Back', callback_data: 'repetitive_task' }]
          ]
        }
      });
    }
    return;
  }

  // Handle edit repetitive task interval
  if (data === 'edit_rep_task_interval') {
    const user = await getUserByTelegramId(userId);
    const repSchedule = await getRepetitiveTaskSchedule(user.id);
    if (repSchedule) {
      await showRepetitiveIntervalPicker(callbackQuery.message.chat.id, repSchedule.channel_id, true, callbackQuery);
    }
    return;
  }

  // Handle delete repetitive task
  if (data === 'delete_rep_task') {
    const user = await getUserByTelegramId(userId);
    const repSchedule = await getRepetitiveTaskSchedule(user.id);
    if (repSchedule) {
      await deleteAutoPostSchedule(repSchedule.id);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `Repetitive task deleted.`,
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Back', callback_data: 'settings' }]
          ]
        }
      });
    }
    return;
  }



  // Handle delete channel
  if (data.startsWith('delete_channel_')) {
    const channelId = parseInt(data.replace('delete_channel_', ''));
    await handleDeleteChannel(callbackQuery, userId, channelId);
    return;
  }

  // Handle channel info
  if (data.startsWith('channel_info_')) {
    const channelId = parseInt(data.replace('channel_info_', ''));
    await handleChannelInfo(callbackQuery, userId, channelId);
    return;
  }

  // Handle post to specific channel by DB channel ID
  if (data.startsWith('post_chan:')) {
    const parts = data.split(':');
    const channelTableId = parseInt(parts[1], 10);
    const platformId = parts[2];
    const currentIndex = parseInt(parts[3], 10);

    const targetChannel = await getUserChannelById(channelTableId);
    if (!targetChannel) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: '❌ Channel not found.',
      });
      return;
    }
    const channelName = targetChannel.channel_name || targetChannel.channel_id;
    await postArticleToChannel(callbackQuery, userId, platformId, currentIndex, targetChannel.channel_id, channelName);
    return;
  }

  // Handle post to specific channel (legacy fallback)
  if (data.startsWith('post_to_channel_')) {
    const raw = data.replace('post_to_channel_', '');
    const lastUnderscore = raw.lastIndexOf('_');
    const currentIndex = parseInt(raw.substring(lastUnderscore + 1), 10);
    const rest = raw.substring(0, lastUnderscore);
    const secondLast = rest.lastIndexOf('_');
    const platformId = rest.substring(secondLast + 1);
    const firstPart = rest.substring(0, secondLast);
    const firstUnderscore = firstPart.indexOf('_');
    const telegramChannelId = firstPart.substring(0, firstUnderscore);
    const channelName = firstPart.substring(firstUnderscore + 1);
    await postArticleToChannel(callbackQuery, userId, platformId, currentIndex, telegramChannelId, channelName);
    return;
  }

  // Handle post to all channels
  if (data.startsWith('post_to_all_')) {
    const parts = data.replace('post_to_all_', '').split('_');
    const platformId = parts[0];
    const currentIndex = parseInt(parts[1]);
    await postArticleToAllChannels(callbackQuery, userId, platformId, currentIndex);
    return;
  }

  // Handle my stats button (public)
  if (data === 'my_stats') {
    const user = await getUserByTelegramId(userId);
    if (!user) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' User not found.',
      });
      return;
    }

    const userPosts = await getUserPosts(user.id);
    const categories = user.categories ? JSON.parse(user.categories) : [];
    const categoryNames = categories.map(catId => {
      const cat = NEWS_CATEGORIES.find(c => c.id === catId);
      return cat ? cat.name : catId;
    });
    const categoriesText = categoryNames.length > 0 ? categoryNames.join(', ') : 'None';

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ` Your Stats\n\n Total Posts: ${user.posts_count || 0}\nYour Categories: ${categoriesText}\n Channel: ${user.channel_name || user.channel_id || 'Not set'}\n👤 Display Name: ${user.display_name || 'Not set'}`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '🏆 Creator Rankings', callback_data: 'view_rankings' }
          ],
          [
            { text: 'Back', callback_data: 'back' }
          ]
        ]
      }
    });
    return;
  }

  // Handle view rankings button (available for all users)
  if (data === 'view_rankings') {
    const rankings = await getCreatorsRanking();
    const callerId = userId;
    const isOwner = callerId === OWNER_CHAT_ID;
    const user = await getUserByTelegramId(callerId);

    let rankText = `🏆 <b>Content Creators Activity Ranking</b>\n\n`;

    const topList = rankings.slice(0, 10);
    topList.forEach((creator, idx) => {
      const medals = ['🥇', '🥈', '🥉'];
      const medal = medals[idx] || `<b>#${idx + 1}</b>`;
      const isYou = creator.telegram_id === callerId ? ' <i>(You)</i>' : '';
      const rawChannel = (creator.channel_name || creator.channel_id || '').replace(/\s+/g, '');
      const channelDisplay = rawChannel
        ? (rawChannel.startsWith('@') || rawChannel.startsWith('-') ? rawChannel : `@${rawChannel}`)
        : 'No channel';

      rankText += `${medal} <b>${channelDisplay}</b>${isYou}\n`;
      rankText += `   Posts: <b>${creator.total_posts}</b>\n\n`;
    });

    const myRankItem = rankings.find(r => r.telegram_id === callerId);
    if (myRankItem) {
      rankText += `━━━━━━━━━━━━━━━━━━━━\n`;
      rankText += `👤 <b>Your Rank:</b> #${myRankItem.rank} of ${rankings.length}\n`;
      rankText += `📝 <b>Total Posts:</b> ${myRankItem.total_posts}\n`;
    }

    const rankKeyboard = [];
    if (isOwner) {
      rankKeyboard.push([
        { text: '🌟 Open Rank Dashboard (Web App)', web_app: { url: 'https://app8909892200.tgcloud.ai/rank.html' } }
      ]);
    }
    rankKeyboard.push([
      { text: '🔄 Refresh', callback_data: 'view_rankings' },
      { text: '« Back', callback_data: 'back' }
    ]);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: rankText,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: rankKeyboard
      }
    });
    return;
  }

  // Handle post edited news to a specific channel from user channels list
  if (data.startsWith('post_edit_channel:')) {
    const parts = data.split(':');
    const channelTableId = parseInt(parts[2], 10);

    try {
      const pendingEdit = await getPendingEdit(callbackQuery.from.id);
      if (!pendingEdit || pendingEdit.text === '__waiting__') {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: '⚠️ No content found. Please try again.',
        });
        return;
      }

      const user = await getUserByTelegramId(callbackQuery.from.id);
      const targetChannel = await getUserChannelById(channelTableId);

      if (!targetChannel) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: '❌ Channel not found.',
        });
        return;
      }

      console.log('Posting edited news to selected user channel:', targetChannel.channel_id);

      const createdPost = await createPost(user.id, targetChannel.channel_id, pendingEdit.text, 'edited', null, pendingEdit.image_url);
      const reactionKeyboard = createdPost ? buildPostReactionKeyboard(createdPost.id) : null;

      if (pendingEdit.image_url) {
        try {
          await api.sendPhoto({
            chat_id: targetChannel.channel_id,
            photo: pendingEdit.image_url,
            caption: pendingEdit.text,
            parse_mode: 'HTML',
            reply_markup: reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined
          });
        } catch (photoError) {
          console.error('Failed to post photo to channel, falling back to text:', photoError);
          await api.sendMessage({
            chat_id: targetChannel.channel_id,
            text: pendingEdit.text,
            parse_mode: 'HTML',
            reply_markup: reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined
          });
        }
      } else {
        await api.sendMessage({
          chat_id: targetChannel.channel_id,
          text: pendingEdit.text,
          parse_mode: 'HTML',
          reply_markup: reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined
        });
      }

      await deletePendingEdit(callbackQuery.from.id);

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✅ Content posted successfully to <b>${targetChannel.channel_name || targetChannel.channel_id}</b>!`,
        parse_mode: 'HTML',
      });
    } catch (error) {
      console.error('Error posting to selected channel:', error);
      if (error instanceof BotApiError) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: `❌ Failed to post: ${error.description}. Make sure the bot is an admin in your channel with "Post Messages" permission.`,
        });
      } else {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: `❌ Failed to post: ${error.message}`,
        });
      }
    }
    return;
  }

  // Handle post edited news to all user channels
  if (data.startsWith('post_edit_all:')) {
    try {
      const pendingEdit = await getPendingEdit(callbackQuery.from.id);
      if (!pendingEdit || pendingEdit.text === '__waiting__') {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: '⚠️ No content found. Please try again.',
        });
        return;
      }

      const user = await getUserByTelegramId(callbackQuery.from.id);
      await migrateUserChannels(userId);
      await removeDuplicateChannels(userId);
      const userChannels = await getUserChannels(user.id);

      if (!userChannels || userChannels.length === 0) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: '❌ No channels found.',
        });
        return;
      }

      let successCount = 0;
      let failCount = 0;

      for (const ch of userChannels) {
        try {
          const createdPost = await createPost(user.id, ch.channel_id, pendingEdit.text, 'edited', null, pendingEdit.image_url);
          const reactionKeyboard = createdPost ? buildPostReactionKeyboard(createdPost.id) : null;

          if (pendingEdit.image_url) {
            try {
              await api.sendPhoto({
                chat_id: ch.channel_id,
                photo: pendingEdit.image_url,
                caption: pendingEdit.text,
                parse_mode: 'HTML',
                reply_markup: reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined
              });
            } catch (err) {
              await api.sendMessage({
                chat_id: ch.channel_id,
                text: pendingEdit.text,
                parse_mode: 'HTML',
                reply_markup: reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined
              });
            }
          } else {
            await api.sendMessage({
              chat_id: ch.channel_id,
              text: pendingEdit.text,
              parse_mode: 'HTML',
              reply_markup: reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined
            });
          }
          successCount++;
        } catch (postErr) {
          console.error(`Failed to post to channel ${ch.channel_id}:`, postErr);
          failCount++;
        }
      }

      await deletePendingEdit(callbackQuery.from.id);

      if (failCount === 0) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: `✅ Posted to all ${successCount} channel(s)!`,
        });
      } else {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: `⚠️ Posted to ${successCount} channel(s), failed on ${failCount} channel(s).`,
        });
      }
    } catch (error) {
      console.error('Error posting to all channels:', error);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `❌ Failed to post: ${error.message}`,
      });
    }
    return;
  }

  // Handle post edited news to user's main channel (public)
  if (data.startsWith('post_edit_user_main:')) {
    console.log('=== post_edit_user_main handler triggered ===');
    console.log('Callback data:', data);
    console.log('User ID:', userId);
    try {
      const pendingEdit = await getPendingEdit(callbackQuery.from.id);
      console.log('Pending edit:', pendingEdit);

      if (!pendingEdit || pendingEdit.text === '__waiting__') {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ' No edited text found. Please try editing again.',
        });
        return;
      }

      const user = await getUserByTelegramId(callbackQuery.from.id);
      console.log('User:', user);

      if (!user || !user.channel_id) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ' Channel not found. Please complete onboarding first.',
        });
        return;
      }

      console.log('Posting edited news to user channel:', user.channel_id);

      // Post with image if available, otherwise just text
      if (pendingEdit.image_url) {
        try {
          await api.sendPhoto({
            chat_id: user.channel_id,
            photo: pendingEdit.image_url,
            caption: pendingEdit.text,
            parse_mode: 'HTML',
          });
        } catch (photoError) {
          console.error('Failed to post edited photo to user channel, falling back to text:', photoError);
          await api.sendMessage({
            chat_id: user.channel_id,
            text: pendingEdit.text,
            parse_mode: 'HTML',
          });
        }
      } else {
        await api.sendMessage({
          chat_id: user.channel_id,
          text: pendingEdit.text,
          parse_mode: 'HTML',
        });
      }

      // Track the post in database
      await createPost(user.id, user.channel_id, pendingEdit.text, 'edited', null, pendingEdit.image_url);

      await deletePendingEdit(callbackQuery.from.id);

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'Edited news posted to your channel!',
      });
    } catch (error) {
      console.error('Error posting edited news to user channel:', error);
      if (error instanceof BotApiError) {
        console.error('Bot API Error code:', error.code, 'description:', error.description);
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ` Failed to post: ${error.description}. Make sure the bot is an admin in your channel with "Post Messages" permission.`,
        });
      } else {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ` Failed to post: ${error.message}`,
        });
      }
    }
    return;
  }

  // Handle post edited news to user's test channel (public)
  if (data.startsWith('post_edit_user_test:')) {
    try {
      const pendingEdit = await getPendingEdit(callbackQuery.from.id);
      if (!pendingEdit || pendingEdit.text === '__waiting__') {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ' No edited text found. Please try editing again.',
        });
        return;
      }

      const user = await getUserByTelegramId(callbackQuery.from.id);
      if (!user || !user.test_channel_id) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: 'Test channel not found. Please configure your test channel in settings.',
        });
        return;
      }

      console.log('Posting edited news to user test channel:', user.test_channel_id);

      // Post with image if available, otherwise just text
      if (pendingEdit.image_url) {
        try {
          await api.sendPhoto({
            chat_id: user.test_channel_id,
            photo: pendingEdit.image_url,
            caption: pendingEdit.text,
            parse_mode: 'HTML',
          });
        } catch (photoError) {
          console.error('Failed to post edited photo to user test channel, falling back to text:', photoError);
          await api.sendMessage({
            chat_id: user.test_channel_id,
            text: pendingEdit.text,
            parse_mode: 'HTML',
          });
        }
      } else {
        await api.sendMessage({
          chat_id: user.test_channel_id,
          text: pendingEdit.text,
          parse_mode: 'HTML',
        });
      }

      // Track the post in database
      await createPost(user.id, user.test_channel_id, pendingEdit.text, 'edited', null, pendingEdit.image_url);

      await deletePendingEdit(callbackQuery.from.id);

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'Edited news posted to your test channel!',
      });
    } catch (error) {
      console.error('Error posting edited news to test channel:', error);
      if (error instanceof BotApiError) {
        console.error('Bot API Error code:', error.code, 'description:', error.description);
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ` Failed to post: ${error.description}. Make sure the bot is an admin in your test channel with "Post Messages" permission.`,
        });
      } else {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ` Failed to post: ${error.message}`,
        });
      }
    }
    return;
  }

  // Handle cancel edit (public)
  if (data === 'cancel_edit') {
    await deletePendingEdit(callbackQuery.from.id);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Edit cancelled.',
    });
    return;
  }

  // Handle back button (public)
  if (data === 'back') {
    const user = await getUserByTelegramId(userId);
    const isOwner = userId === OWNER_CHAT_ID;

    if (isOwner) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' TF Agent እንኳን ደህና መጡ!\n\nይህ Bot TF ቻናልዎን ያስተዳድራል።\nከታች ያሉትን አማራጮች ይጫኑ።',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'idea', callback_data: 'new_idea' },
              { text: ' news', callback_data: 'get_news' }
            ],
            [
              { text: 'Rates', callback_data: 'get_rates' },
              { text: 'Settings', callback_data: 'settings' }
            ],
            [
              { text: 'Manage Users', callback_data: 'owner_manage_users' },
              { text: ' Analytics Dashboard', web_app: { url: 'https://app8909892200.tgcloud.ai/' } }
            ]
          ]
        }
      });
    } else {
      // Show user/guest mode choice for non-owner users
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' Welcome to TF\n\nChoose how you want to use the bot:',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'User', callback_data: 'choose_user' },
              { text: ' Guest', callback_data: 'choose_guest' }
            ],
            [
              { text: 'Refresh', callback_data: 'refresh_user_type' }
            ],
            [
              { text: 'Back', callback_data: 'back' }
            ]
          ]
        }
      });
    }
    return;
  }

  // Owner-specific callbacks (authorization check)
  if (userId !== OWNER_CHAT_ID) {
    await api.answerCallbackQuery({
      callback_query_id: callbackQuery.id,
      text: '⛔ Unauthorized',
    });
    return;
  }

  // Handle owner_manage_users
  if (data === 'owner_manage_users') {
    await clearPendingChannelAdd(userId);
    const allUsers = await getAllUsers();
    let text = `👥 <b>User Management (${allUsers.length} total)</b>\n\nSelect a user to view their posts, clear data/onboarding, or delete:`;
    const keyboard = [];

    allUsers.slice(0, 15).forEach(u => {
      const uname = u.username ? `@${u.username}` : (u.display_name || `User #${u.id}`);
      keyboard.push([
        { text: `${uname} (${u.posts_count || 0} posts)`, callback_data: `admin_user_${u.id}` }
      ]);
    });

    keyboard.push([
      { text: 'Open Web Dashboard', web_app: { url: 'https://app8909892200.tgcloud.ai/' } }
    ]);
    keyboard.push([
      { text: 'Back', callback_data: 'back' }
    ]);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: text,
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: keyboard }
    });
    return;
  }

  // Handle individual user details & manage options
  if (data.startsWith('admin_user_')) {
    const targetUserId = parseInt(data.replace('admin_user_', ''), 10);
    const targetUser = await getUserById(targetUserId);

    if (userId === OWNER_CHAT_ID) {
      await clearPendingChannelAdd(userId);
    }

    if (!targetUser) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: '❌ User not found.',
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: 'owner_manage_users' }]] }
      });
      return;
    }

    const uname = targetUser.username ? `@${targetUser.username}` : (targetUser.display_name || `User #${targetUser.id}`);
    const userPosts = await getUserPosts(targetUser.id);
    const dateStr = targetUser.created_at ? new Date(Number(targetUser.created_at) > 1e11 ? Number(targetUser.created_at) : Number(targetUser.created_at) * 1000).toLocaleDateString() : 'Unknown';

    let text = `👤 <b>Creator Profile: ${uname}</b>\n\n`;
    text += `• <b>User ID:</b> ${targetUser.id}\n`;
    text += `• <b>Telegram ID:</b> <code>${targetUser.telegram_id}</code>\n`;
    text += `• <b>Type:</b> ${targetUser.user_type || 'user'}\n`;
    text += `• <b>Status:</b> ${targetUser.onboarding_step === 'completed' ? 'Active' : 'Onboarding'}\n`;
    text += `• <b>Main Channel:</b> ${targetUser.channel_name || targetUser.channel_id || 'None'}\n`;
    text += `• <b>Total Posts:</b> ${targetUser.posts_count || 0}\n`;
    text += `• <b>Joined:</b> ${dateStr}\n\n`;

    if (userPosts.length > 0) {
      text += `<b>Latest Published Content:</b>\n`;
      userPosts.slice(0, 3).forEach((p, idx) => {
        const snippet = (p.content || '').replace(/<[^>]*>/g, '').substring(0, 75).trim();
        text += `${idx + 1}. [${p.category || 'News'}] ${snippet}...\n`;
      });
    } else {
      text += `<i>No published posts yet.</i>\n`;
    }

    const keyboard = [
      [
        { text: 'View All Posts', callback_data: `admin_view_posts_${targetUser.id}` }
      ],
      [
        { text: 'Reset Onboarding & Data', callback_data: `admin_clear_data_${targetUser.id}` },
        { text: 'Clear Posts', callback_data: `admin_clear_posts_${targetUser.id}` }
      ],
      [
        { text: 'Delete User', callback_data: `admin_delete_user_${targetUser.id}` }
      ],
      [
        { text: 'Back to Users', callback_data: 'owner_manage_users' }
      ]
    ];

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: text,
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: keyboard }
    });
    return;
  }

  // Handle viewing all user posts in bot (with halfway & full view toggle)
  if (data.startsWith('admin_view_posts_') || data.startsWith('admin_view_posts_full_')) {
    const isFull = data.startsWith('admin_view_posts_full_');
    const targetUserId = parseInt(data.replace(isFull ? 'admin_view_posts_full_' : 'admin_view_posts_', ''), 10);
    const targetUser = await getUserById(targetUserId);
    const userPosts = await getUserPosts(targetUserId);

    const uname = targetUser ? (targetUser.username ? `@${targetUser.username}` : `User #${targetUser.id}`) : `User #${targetUserId}`;
    let text = `📰 <b>Posts by ${uname} (${userPosts.length} total) — ${isFull ? '🔍 FULL VIEW' : '📖 HALFWAY PREVIEW'}:</b>\n\n`;

    if (userPosts.length === 0) {
      text += '<i>No posts found for this user.</i>';
    } else {
      userPosts.slice(0, 6).forEach((p, i) => {
        const clean = (p.content || '').replace(/<[^>]*>/g, '').trim();
        // Halfway gives ~200 characters preview; full gives complete text up to Telegram message limit
        const body = isFull ? clean : (clean.length > 200 ? clean.substring(0, 200) + '...' : clean);
        text += `<b>${i + 1}.</b> 📢 ${p.channel_id || 'Channel'} [${p.category || 'News'}]\n${body}\n\n`;
      });
    }

    const keyboard = [
      [
        isFull
          ? { text: 'Switch to Halfway View', callback_data: `admin_view_posts_${targetUserId}` }
          : { text: 'Switch to Full View', callback_data: `admin_view_posts_full_${targetUserId}` }
      ],
      [
        { text: 'Back to User', callback_data: `admin_user_${targetUserId}` }
      ]
    ];

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: text.substring(0, 4000),
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: keyboard
      }
    });
    return;
  }

  // Handle action clear data in bot
  if (data.startsWith('admin_clear_data_')) {
    const targetUserId = parseInt(data.replace('admin_clear_data_', ''), 10);
    try {
      await clearUserData(targetUserId);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✅ Successfully cleared channels, custom sources, schedules, and structures for User #${targetUserId}. User reset to fresh onboarding.`,
        reply_markup: { inline_keyboard: [[{ text: 'Back to User', callback_data: `admin_user_${targetUserId}` }]] }
      });
    } catch (err) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `❌ Error clearing data: ${err.message}`,
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: `admin_user_${targetUserId}` }]] }
      });
    }
    return;
  }

  // Handle action clear posts in bot
  if (data.startsWith('admin_clear_posts_')) {
    const targetUserId = parseInt(data.replace('admin_clear_posts_', ''), 10);
    try {
      await clearUserPosts(targetUserId);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `✅ Successfully cleared post records and reset posts count to 0 for User #${targetUserId}.`,
        reply_markup: { inline_keyboard: [[{ text: 'Back to User', callback_data: `admin_user_${targetUserId}` }]] }
      });
    } catch (err) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `❌ Error clearing posts: ${err.message}`,
        reply_markup: { inline_keyboard: [[{ text: 'Back', callback_data: `admin_user_${targetUserId}` }]] }
      });
    }
    return;
  }

  // Handle action delete user in bot - ask for "Delete" confirmation
  if (data.startsWith('admin_delete_user_')) {
    const targetUserId = parseInt(data.replace('admin_delete_user_', ''), 10);
    const targetUser = await getUserById(targetUserId);
    const userLabel = targetUser ? (targetUser.username ? `@${targetUser.username}` : `User #${targetUser.id}`) : `User #${targetUserId}`;

    // Store pending delete confirmation in pendingChannelAdd
    await setPendingChannelAdd(userId, `waiting_confirm_delete_user_${targetUserId}`, userLabel);

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `⚠️ <b>Confirm Deletion of ${userLabel}</b>\n\nThis will permanently delete this user and ALL their channels, schedules, structures, and posts history.\n\nTo confirm, please reply with the word <b>Delete</b>:`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Cancel', callback_data: `admin_user_${targetUserId}` }]
        ]
      }
    });
    return;
  }

  // Handle new_idea button (owner only)
  if (data === 'new_idea') {
    try {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'Generating idea...',
      });

      const user = await getUserByTelegramId(userId);
      const idea = await generateIdea(user.telegram_id);

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: idea.content,
        reply_markup: {
          inline_keyboard: [
            [
              { text: ' Approve & Post', callback_data: `approve_${idea.id}` },
              { text: ' Reject — New Idea', callback_data: `reject_${idea.id}` }
            ],
            [
              { text: 'Back', callback_data: 'back' }
            ]
          ]
        }
      });

    } catch (error) {
      console.error('Error in new_idea callback:', error);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' Failed to generate idea. Please try again.',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'idea', callback_data: 'new_idea' },
              { text: ' news', callback_data: 'get_news' }
            ]
          ]
        }
      });
    }
  }

  // Handle newsTrueFeed - post to main channel, then show next article (owner only)
  if (data.startsWith('news_truefeed_')) {
    const parts = data.replace('news_truefeed_', '').split('_');
    const platformId = parts[0];
    const currentIndex = parseInt(parts[1]);

    const platform = getPlatformById(platformId);

    if (!platform) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'Platform not found.',
      });
      return;
    }

    const user = await getUserByTelegramId(userId);

    try {
      const articles = await fetchRSSFeed(platform.url, platform.name);

      if (currentIndex >= articles.length) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ' Article no longer available.',
        });
        return;
      }

      const article = articles[currentIndex];
      const showSourceLink = user?.show_source_link === 1;
      const useDotPunctuation = user?.use_dot_punctuation === 1;
      const articleText = await formatNewsArticle(article, '@true_feed', showSourceLink, useDotPunctuation, userId);
      
      // Record created post & build funny sticker reaction keyboard
      const createdPost = await createPost(user?.id || 1, TRUE_FEED_CHANNEL_ID, articleText, article.category || 'news', platform.name, article.image);
      const reactionKeyboard = createdPost ? buildPostReactionKeyboard(createdPost.id) : null;
      const postMarkup = reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined;

      // Post to the TF channel with interactive funny sticker reactions
      if (article.image) {
        try {
          await api.sendPhoto({
            chat_id: TRUE_FEED_CHANNEL_ID,
            photo: article.image,
            caption: articleText,
            parse_mode: 'HTML',
            reply_markup: postMarkup,
          });
        } catch (photoError) {
          console.error('Failed to send photo to channel, falling back to text:', photoError.message);
          await api.sendMessage({
            chat_id: TRUE_FEED_CHANNEL_ID,
            text: articleText,
            parse_mode: 'HTML',
            reply_markup: postMarkup,
          });
        }
      } else {
        await api.sendMessage({
          chat_id: TRUE_FEED_CHANNEL_ID,
          text: articleText,
          parse_mode: 'HTML',
          reply_markup: postMarkup,
        });
      }
      
      // Confirm to the owner
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' Posted toTrueFeed!',
      });
      
    } catch (error) {
      console.error('Error posting article toTrueFeed:', error);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ` Failed to post article: ${error.message}`,
      });
    }
    
    // Show next article
    await showNextArticle(callbackQuery, platformId, currentIndex);
  }
  
  // Handle newsTest - post to test channel, then show next article (owner only)
  if (data.startsWith('news_test_')) {
    const parts = data.replace('news_test_', '').split('_');
    const platformId = parts[0];
    const currentIndex = parseInt(parts[1]);

    const platform = getPlatformById(platformId);

    if (!platform) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'Platform not found.',
      });
      return;
    }

    const user = await getUserByTelegramId(userId);

    try {
      const articles = await fetchRSSFeed(platform.url, platform.name);

      if (currentIndex >= articles.length) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ' Article no longer available.',
        });
        return;
      }

      const article = articles[currentIndex];
      const showSourceLink = user?.show_source_link === 1;
      const useDotPunctuation = user?.use_dot_punctuation === 1;
      const articleText = await formatNewsArticle(article, '@true_feed', showSourceLink, useDotPunctuation, userId);

      const createdPost = await createPost(user?.id || 1, TEST_CHANNEL_ID, articleText, article.category || 'news', platform.name, article.image);
      const reactionKeyboard = createdPost ? buildPostReactionKeyboard(createdPost.id) : null;
      const postMarkup = reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined;

      // Post to theTest channel
      if (article.image) {
        try {
          await api.sendPhoto({
            chat_id: TEST_CHANNEL_ID,
            photo: article.image,
            caption: articleText,
            parse_mode: 'HTML',
            reply_markup: postMarkup,
          });
        } catch (photoError) {
          console.error('Failed to send photo to test channel, falling back to text:', photoError.message);
          await api.sendMessage({
            chat_id: TEST_CHANNEL_ID,
            text: articleText,
            parse_mode: 'HTML',
            reply_markup: postMarkup,
          });
        }
      } else {
        await api.sendMessage({
          chat_id: TEST_CHANNEL_ID,
          text: articleText,
          parse_mode: 'HTML',
          reply_markup: postMarkup,
        });
      }

      // Confirm to the owner
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' Posted toTest channel!',
      });

    } catch (error) {
      console.error('Error posting article to test channel:', error);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ` Failed to post article: ${error.message}`,
      });
    }

    // Show next article
    await showNextArticle(callbackQuery, platformId, currentIndex);
  }

  // Handle post edited news toTrueFeed (owner only)
  if (data.startsWith('post_edit_truefeed:')) {
    try {
      const pendingEdit = await getPendingEdit(callbackQuery.from.id);
      if (!pendingEdit || pendingEdit.text === '__waiting__') {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ' No edited text found. Please try editing again.',
        });
        return;
      }

      console.log('Posting edited news toTrueFeed channel:', TRUE_FEED_CHANNEL_ID);

      const createdPost = await createPost(user?.id || 1, TRUE_FEED_CHANNEL_ID, pendingEdit.text, 'edited', null, pendingEdit.image_url);
      const reactionKeyboard = createdPost ? buildPostReactionKeyboard(createdPost.id) : null;
      const postMarkup = reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined;

      // Post with image if available, otherwise just text
      if (pendingEdit.image_url) {
        try {
          await api.sendPhoto({
            chat_id: TRUE_FEED_CHANNEL_ID,
            photo: pendingEdit.image_url,
            caption: pendingEdit.text,
            parse_mode: 'HTML',
            reply_markup: postMarkup,
          });
        } catch (photoError) {
          console.error('Failed to post edited photo toTrueFeed, falling back to text:', photoError);
          await api.sendMessage({
            chat_id: TRUE_FEED_CHANNEL_ID,
            text: pendingEdit.text,
            parse_mode: 'HTML',
            reply_markup: postMarkup,
          });
        }
      } else {
        await api.sendMessage({
          chat_id: TRUE_FEED_CHANNEL_ID,
          text: pendingEdit.text,
          parse_mode: 'HTML',
          reply_markup: postMarkup,
        });
      }

      await deletePendingEdit(callbackQuery.from.id);

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'Edited news posted toTrueFeed!',
      });
    } catch (error) {
      console.error('Error posting edited news toTrueFeed:', error);
      if (error instanceof BotApiError) {
        console.error('Bot API Error code:', error.code, 'description:', error.description);
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ` Failed to post: ${error.description}`,
        });
      } else {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ` Failed to post: ${error.message}`,
        });
      }
    }
  }

  // Handle post edited news toTest (owner only)
  if (data.startsWith('post_edit_test:')) {
    try {
      const pendingEdit = await getPendingEdit(callbackQuery.from.id);
      if (!pendingEdit || pendingEdit.text === '__waiting__') {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ' No edited text found. Please try editing again.',
        });
        return;
      }

      console.log('Posting edited news toTest channel:', TEST_CHANNEL_ID);

      const createdPost = await createPost(user?.id || 1, TEST_CHANNEL_ID, pendingEdit.text, 'edited', null, pendingEdit.image_url);
      const reactionKeyboard = createdPost ? buildPostReactionKeyboard(createdPost.id) : null;
      const postMarkup = reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined;

      // Post with image if available, otherwise just text
      if (pendingEdit.image_url) {
        try {
          await api.sendPhoto({
            chat_id: TEST_CHANNEL_ID,
            photo: pendingEdit.image_url,
            caption: pendingEdit.text,
            parse_mode: 'HTML',
            reply_markup: postMarkup,
          });
        } catch (photoError) {
          console.error('Failed to post edited photo toTest channel, falling back to text:', photoError);
          await api.sendMessage({
            chat_id: TEST_CHANNEL_ID,
            text: pendingEdit.text,
            parse_mode: 'HTML',
            reply_markup: postMarkup,
          });
        }
      } else {
        await api.sendMessage({
          chat_id: TEST_CHANNEL_ID,
          text: pendingEdit.text,
          parse_mode: 'HTML',
          reply_markup: postMarkup,
        });
      }

      await deletePendingEdit(callbackQuery.from.id);

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'Edited news posted toTest channel!',
      });
    } catch (error) {
      console.error('Error posting edited news toTest channel:', error);
      if (error instanceof BotApiError) {
        console.error('Bot API Error code:', error.code, 'description:', error.description);
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ` Failed to post: ${error.description}`,
        });
      } else {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ` Failed to post: ${error.message}`,
        });
      }
    }
  }

  // Handle approve button
  if (data.startsWith('approve_')) {
    const ideaId = parseInt(data.replace('approve_', ''));
    
    try {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' Approving and posting idea...',
      });
      
      const idea = await getIdeaById(ideaId);
      
      if (!idea) {
        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: ' Idea not found.',
        });
        return;
      }
      
      // Post to the TF channel
      await api.sendMessage({
        chat_id: TRUE_FEED_CHANNEL_ID,
        text: idea.content,
      });
      
      await markPosted(ideaId);
      
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' Idea approved and posted to channel!',
      });
      
    } catch (error) {
      console.error('Error approving idea:', error);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ` Failed to approve idea: ${error.message}`,
      });
    }
  }
  
  // Handle reject button
  if (data.startsWith('reject_')) {
    const ideaId = parseInt(data.replace('reject_', ''));

    try {
      await markRejected(ideaId);

      // Generate new idea
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'Generating idea...',
      });

      const user = await getUserByTelegramId(userId);
      const idea = await generateIdea(user.telegram_id);

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: idea.content,
        reply_markup: {
          inline_keyboard: [
            [
              { text: ' Approve & Post', callback_data: `approve_${idea.id}` },
              { text: ' Reject — New Idea', callback_data: `reject_${idea.id}` }
            ],
            [
              { text: 'Back', callback_data: 'back' }
            ]
          ]
        }
      });

    } catch (error) {
      console.error('Error rejecting idea:', error);
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' Failed to reject idea.',
      });
    }
  }
}

// Onboarding handler functions

async function handleCheckJoin(callbackQuery, userId) {
  try {
    // Check if user is a member of TF channel
    const chatMember = await api.getChatMember({
      chat_id: TRUE_FEED_CHANNEL_ID,
      user_id: userId
    });

    if (chatMember.status === 'left' || chatMember.status === 'kicked') {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' You haven\'t joined the TF channel yet. Please join first:',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Join TF Channel', url: 'https://t.me/true_feed' }
            ],
            [
              { text: 'I\'ve Joined', callback_data: 'check_join' }
            ]
          ]
        }
      });
      return;
    }

    // User is a member, proceed to next step
    await updateUserOnboardingStep(userId, 'provide_channel_id');
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: '🎉 <b>You\'ve joined the channel!</b>\n\n📝 <b>Step 1: Connect Your Channel or Group</b>\n\nTap the <b>"📢 Choose Channel"</b> button below to select from your channels, or send your channel username (e.g. <code>@yourchannel</code>), link, or forward a post.',
      parse_mode: 'HTML',
      reply_markup: {
        keyboard: [
          [
            {
              text: 'Choose My Channel',
              request_chat: {
                request_id: 1,
                chat_is_channel: true,
                chat_is_created: true,
                request_title: true,
                request_username: true
              }
            },
            {
              text: 'Choose My Group',
              request_chat: {
                request_id: 2,
                chat_is_channel: false,
                chat_is_created: true,
                request_title: true,
                request_username: true
              }
            }
          ]
        ],
        resize_keyboard: true,
        one_time_keyboard: true
      }
    });
  } catch (error) {
    console.error('Error checking channel membership:', error);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Failed to verify channel membership. Please try again.',
    });
  }
}

async function handleChangeChannel(callbackQuery, userId) {
  await updateUserOnboardingStep(userId, 'provide_channel_id');
  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: '📝 <b>Select Your Channel or Group</b>\n\nTap <b>"📢 Choose My Channel"</b> below to pick from channels you own, or send your username/link/forwarded message.',
    parse_mode: 'HTML',
    reply_markup: {
      keyboard: [
        [
          {
            text: 'Choose My Channel',
            request_chat: {
              request_id: 1,
              chat_is_channel: true,
              chat_is_created: true,
              request_title: true,
              request_username: true
            }
          },
          {
            text: 'Choose My Group',
            request_chat: {
              request_id: 2,
              chat_is_channel: false,
              chat_is_created: true,
              request_title: true,
              request_username: true
            }
          }
        ]
      ],
      resize_keyboard: true,
      one_time_keyboard: true
    }
  });
}

async function handleBotAdminAdded(callbackQuery, userId) {
  console.log('=== handleBotAdminAdded START ===');
  console.log('userId:', userId);

  try {
    const user = await getUserByTelegramId(userId);
    console.log('User found:', !!user);
    if (user) {
      console.log('User channel_id:', user.channel_id);
      console.log('User onboarding_step:', user.onboarding_step);
    }

    // Check if user is in pending channel add flow first
    const pendingChannel = await getPendingChannelAdd(userId);
    console.log('Pending channel:', pendingChannel);

    if (pendingChannel && pendingChannel.channelId && pendingChannel.channelId !== 'waiting') {
      console.log('Processing pending channel add flow');
      let targetChannelId = pendingChannel.channelId;
      let targetChannelName = pendingChannel.channelName || targetChannelId;

      console.log('Checking pending channel admin status for:', targetChannelId);
      const { isAdmin, status, botUsername, activeChannelId } = await checkBotAdminStatus(api, targetChannelId);
      console.log('Admin check result:', { isAdmin, status, activeChannelId });

      if (isAdmin) {
        console.log('Bot is admin, adding channel');
        if (activeChannelId) targetChannelId = activeChannelId;
        try {
          const enriched = await resolveChannelMetadata(api, targetChannelId, targetChannelName);
          targetChannelId = enriched.channelId;
          targetChannelName = enriched.channelName;
        } catch (e) {
          console.log('Error enriching metadata:', e.message);
        }

        await addUserChannel(user.id, targetChannelId, targetChannelName, 0, 0);
        await clearPendingChannelAdd(userId);

        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: `✅ Channel "${targetChannelName}" has been added successfully!\n\nYou can now post content to this channel.`,
          reply_markup: {
            inline_keyboard: [
              [{ text: '⚙️ Settings', callback_data: 'settings' }]
            ]
          }
        });
        console.log('=== handleBotAdminAdded END (pending channel added) ===');
        return;
      } else {
        console.log('Bot is not admin in pending channel');
        const botTag = botUsername ? `@${botUsername}` : 'this bot';
        const addBotUrl = botUsername
          ? `https://t.me/${botUsername}?startgroup=true&admin=post_messages+edit_messages+delete_messages`
          : null;

        const keyboardRows = [];
        if (addBotUrl) {
          keyboardRows.push([{ text: '➕ Add Bot as Admin Automatically', url: addBotUrl }]);
        }
        keyboardRows.push([{ text: 'Done', callback_data: 'bot_admin_added' }]);
        keyboardRows.push([{ text: 'Settings', callback_data: 'settings' }]);

        await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
          text: `❌ The bot is not yet an administrator in <b>${targetChannelId}</b>.\n\nPlease ensure:\n1. You added ${botTag} as an administrator in your channel with <b>Post Messages</b> permission.\n2. Tap <b>"Done"</b> below to verify:`,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: keyboardRows
          }
        });
        console.log('=== handleBotAdminAdded END (pending channel not admin) ===');
        return;
      }
    }

    if (!user || !user.channel_id) {
      console.log('No user or no channel_id');
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: '❌ Channel ID not found. Please provide your channel first.',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Provide Channel', callback_data: 'change_channel' }
            ]
          ]
        }
      });
      console.log('=== handleBotAdminAdded END (no channel) ===');
      return;
    }

    let channelId = user.channel_id;
    console.log('Checking bot admin status for onboarding channel:', channelId);

    const { isAdmin, status, botUsername, activeChannelId, error } = await checkBotAdminStatus(api, channelId);
    console.log('Admin check result:', { isAdmin, status, activeChannelId, error });

    if (!isAdmin) {
      console.log('Bot is not admin in onboarding channel');
      const botTag = botUsername ? `@${botUsername}` : 'this bot';
      const addBotUrl = botUsername
        ? `https://t.me/${botUsername}?startgroup=true&admin=post_messages+edit_messages+delete_messages`
        : null;

      const keyboardRows = [];
      if (addBotUrl) {
        keyboardRows.push([{ text: '➕ Add Bot as Admin Automatically', url: addBotUrl }]);
      }
      keyboardRows.push([{ text: 'Done', callback_data: 'bot_admin_added' }]);
      keyboardRows.push([{ text: 'Change Channel', callback_data: 'change_channel' }]);

      const errText = error?.description || error?.message || '';
      let detailMsg = '';
      if (errText.includes('chat not found')) {
        detailMsg = `\n\n⚠️ Telegram could not find channel "${channelId}".\n• If your channel is public, please make sure the username is correct (e.g., @mychannel).\n• If your channel is private, forward any post from your channel directly to this chat!`;
      }

      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `❌ The bot is not yet an administrator in <b>${channelId}</b>.${detailMsg}\n\nPlease make sure:\n1. Add ${botTag} to your channel\n2. Promote the bot to <b>Administrator</b> with <b>Post Messages</b> permission\n\nOnce done, click <b>"Done"</b>:`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: keyboardRows
        }
      });
      console.log('=== handleBotAdminAdded END (onboarding not admin) ===');
      return;
    }

    // Bot is verified as admin!
    console.log('Bot is admin, proceeding to next step');
    if (activeChannelId && activeChannelId !== channelId) {
      channelId = activeChannelId;
    }
    try {
      const enriched = await resolveChannelMetadata(api, channelId, user.channel_name);
      if (enriched.channelId !== user.channel_id || enriched.channelName !== user.channel_name) {
        channelId = enriched.channelId;
        await updateUserChannelId(userId, enriched.channelId, enriched.channelName);
      }
    } catch (e) {
      console.log('Error enriching metadata:', e.message);
    }

    await updateUserOnboardingStep(userId, 'select_categories');
    await showCategorySelection(callbackQuery.message.chat.id, callbackQuery);
    console.log('=== handleBotAdminAdded END (onboarding success) ===');
  } catch (error) {
    console.error('ERROR in handleBotAdminAdded:', error);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `❌ An error occurred: ${error.message}`,
    });
  }
}

async function showCategorySelection(chatId, callbackQuery = null) {
  const keyboard = [];
  for (let i = 0; i < NEWS_CATEGORIES.length; i += 3) {
    const row = [];
    for (let j = 0; j < 3 && i + j < NEWS_CATEGORIES.length; j++) {
      row.push({
        text: NEWS_CATEGORIES[i + j].name,
        callback_data: `select_category_${NEWS_CATEGORIES[i + j].id}`
      });
    }
    keyboard.push(row);
  }

  keyboard.push([
    { text: 'Add Custom Source', callback_data: 'add_custom_source' }
  ]);
  keyboard.push([
    { text: 'Complete Setup', callback_data: 'complete_setup' }
  ]);

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: '📂 Step 4: Select Content Categories\n\nChoose the types of content you want to generate:',
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

async function handleSelectCategory(callbackQuery, userId, data) {
  const category = data.replace('select_category_', '');
  const user = await getUserByTelegramId(userId);

  let categories = [];
  if (user.categories) {
    try {
      categories = JSON.parse(user.categories);
    } catch (e) {
      categories = [];
    }
  }

  if (!categories.includes(category)) {
    categories.push(category);
    await updateUserCategories(userId, categories);
  }

  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: ` Added "${category}" to your categories!`,
  });

  // Show category selection again
  const keyboard = [];
  for (let i = 0; i < NEWS_CATEGORIES.length; i += 3) {
    const row = [];
    for (let j = 0; j < 3 && i + j < NEWS_CATEGORIES.length; j++) {
      const cat = NEWS_CATEGORIES[i + j];
      const isSelected = categories.includes(cat.id);
      row.push({
        text: `${isSelected ? ' ' : ''}${cat.name}`,
        callback_data: `select_category_${cat.id}`
      });
    }
    keyboard.push(row);
  }

  keyboard.push([
    { text: ' Add Custom Source', callback_data: 'add_custom_source' }
  ]);
  keyboard.push([
    { text: ' Complete Setup', callback_data: 'complete_setup' }
  ]);

  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: ' Step 5: Select Content Categories\n\nChoose the types of content you want to generate:',
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

async function handleAddCustomSource(callbackQuery, userId) {
  await updateUserOnboardingStep(userId, 'add_custom_source_name');
  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: 'Add Custom Source\n\nSend me the name of your custom source (e.g., "My Blog"):',
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Cancel', callback_data: 'get_news' }
        ]
      ]
    }
  });
}

async function handleCompleteSetup(callbackQuery, userId) {
  const user = await getUserByTelegramId(userId);

  if (!user.channel_id) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Please complete all setup steps first.',
    });
    return;
  }

  await updateUserOnboardingStep(userId, 'completed');

  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: ' Setup Complete!\n\nYou can now start generating content for your channel. Click the button below to begin:',
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Generate Content', callback_data: 'generate_content' }
        ]
      ]
    }
  });
}

async function handleGenerateContent(callbackQuery, userId) {
  const user = await getUserByTelegramId(userId);

  if (!user || !user.channel_id) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Please complete setup first.',
    });
    return;
  }

  const customSources = await getCustomSources(user.id);

  const keyboard = [];
  for (let i = 0; i < NEWS_CATEGORIES.length; i += 3) {
    const row = [];
    for (let j = 0; j < 3 && i + j < NEWS_CATEGORIES.length; j++) {
      row.push({
        text: NEWS_CATEGORIES[i + j].name,
        callback_data: `news_cat_${NEWS_CATEGORIES[i + j].id}`
      });
    }
    keyboard.push(row);
  }

  // Display My Sources button and Add Source button
  if (customSources.length > 0) {
    keyboard.push([
      { text: `My Sources (${customSources.length})`, callback_data: 'news_cat_custom' },
      { text: 'Add Source', callback_data: 'add_custom_source' }
    ]);
  } else {
    keyboard.push([
      { text: 'Add Source', callback_data: 'add_custom_source' }
    ]);
  }

  keyboard.push([
    { text: 'All Sources', callback_data: 'news_cat_all' },
    { text: 'Credits', callback_data: 'news_cat_credits' }
  ]);

  keyboard.push([
    { text: 'Rates', callback_data: 'get_rates' }
  ]);

  keyboard.push([
    { text: 'Main Menu', callback_data: 'back' }
  ]);

  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: ' Select a category to generate content:',
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

async function handleGetRates(callbackQuery, userId) {
  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: ' <b>ExchangeRates</b>\n\nSelect a rate to view:',
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Dollar (USD/ETB)', callback_data: 'rate_dollar' },
          { text: 'Bitcoin (BTC)', callback_data: 'rate_btc' }
        ],
        [
          { text: 'Back', callback_data: 'back' }
        ]
      ]
    }
  });
}

async function handleGetCredits(callbackQuery, userId) {
  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: '💰 <b>Free Credits & Resources</b>\n\nTop platforms for free AI credits, software credits, and startup resources:',
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'AI Credits & Startups', url: 'https://aicreditsandstartups.com' }
        ],
        [
          { text: 'AICredits.dev', url: 'https://aicredits.dev' }
        ],
        [
          { text: 'FreeCredit.ai', url: 'https://freecredit.ai' }
        ],
        [
          { text: 'Find AI Credits', url: 'https://findaicredits.com' }
        ],
        [
          { text: 'Secret', url: 'https://www.joinsecret.com/' }
        ],
        [
          { text: 'NachoNacho', url: 'https://nachonacho.com/' }
        ],
        [
          { text: 'FounderPass', url: 'https://www.founderpass.com/' }
        ],
        [
          { text: 'Cloud Credits', url: 'https://cloudcredits.io/' }
        ],
        [
          { text: 'Startup Perks', url: 'https://www.startup-perks.com/' }
        ],
        [
          { text: 'F6S Deals', url: 'https://www.f6s.com/deals' }
        ],
        [
          { text: 'OpenVC', url: 'https://www.openvc.app/' }
        ],
        [
          { text: 'NVIDIA Inception', url: 'https://www.nvidia.com/en-us/startups/' }
        ],
        [
          { text: 'Microsoft for Startups', url: 'https://foundershub.startups.microsoft.com/' }
        ],
        [
          { text: 'Google Cloud for Startups', url: 'https://cloud.google.com/startup' }
        ],
        [
          { text: 'AWS Activate', url: 'https://aws.amazon.com/activate/' }
        ],
        [
          { text: 'Cloudflare for Startups', url: 'https://www.cloudflare.com/lp/startups/' }
        ],
        [
          { text: 'Mercury Perks', url: 'https://mercury.com/perks' }
        ],
        [
          { text: 'Brex', url: 'https://www.brex.com/' }
        ],
        [
          { text: 'Ramp', url: 'https://ramp.com/' }
        ],
        [
          { text: 'Modal', url: 'https://modal.com/pricing' }
        ],
        [
          { text: 'Lightning AI', url: 'https://lightning.ai/pricing' }
        ],
        [
          { text: 'Vultr ($300 Credit)', url: 'https://www.vultr.com/promo/try300/' }
        ],
        [
          { text: 'Groq Console', url: 'https://console.groq.com/' }
        ],
        [
          { text: 'OpenRouter', url: 'https://openrouter.ai/' }
        ],
        [
          { text: 'Together AI', url: 'https://www.together.ai/pricing' }
        ],
        [
          { text: 'Google AI Studio', url: 'https://aistudio.google.com/' }
        ],
        [
          { text: 'Hugging Face Spaces', url: 'https://huggingface.co/spaces' }
        ],
        [
          { text: 'RunPod', url: 'https://www.runpod.io/' }
        ],
        [
          { text: 'Lambda Labs GPU Cloud', url: 'https://lambdalabs.com/service/gpu-cloud' }
        ],
        [
          { text: 'NVIDIA NIM & APIs', url: 'https://build.nvidia.com/explore/discover' }
        ],
        [
          { text: 'AMD AI Developer Program', url: 'https://www.amd.com/en/developer/ai-developer-program.html' }
        ],
        [
          { text: 'Replicate', url: 'https://replicate.com/pricing' }
        ],
        [
          { text: 'DeepInfra', url: 'https://deepinfra.com/' }
        ],
        [
          { text: 'Fireworks AI', url: 'https://www.fireworks.ai/' }
        ],
        [
          { text: 'Hyperbolic', url: 'https://hyperbolic.xyz/' }
        ],
        [
          { text: 'Back', callback_data: 'back' }
        ]
      ]
    }
  });
}

async function handleDollarRate(callbackQuery, userId) {
  let loadingMsg = null;
  try {
    loadingMsg = await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: '⏳ Fetching Ethiopian dollar rates...',
    });

    const rates = await fetchEthiopianDollarRates();
    const message = formatEthiopianRates(rates);

    if (loadingMsg && loadingMsg.message_id) {
      try {
        await api.deleteMessage({
          chat_id: callbackQuery.message.chat.id,
          message_id: loadingMsg.message_id
        });
      } catch (_) {}
    }

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: message,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Refresh', callback_data: 'rate_dollar' }
          ],
          [
            { text: 'Back', callback_data: 'get_rates' }
          ]
        ]
      }
    });
  } catch (error) {
    console.error('Error handling dollar rate:', error);
    if (loadingMsg && loadingMsg.message_id) {
      try {
        await api.deleteMessage({
          chat_id: callbackQuery.message.chat.id,
          message_id: loadingMsg.message_id
        });
      } catch (_) {}
    }
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: '❌ Failed to fetch dollar rates. Please try again later.',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Back', callback_data: 'get_rates' }
          ]
        ]
      }
    });
  }
}

async function handleBTCRate(callbackQuery, userId) {
  let loadingMsg = null;
  try {
    loadingMsg = await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: '⏳ Fetching Bitcoin price...',
    });

    const btcData = await fetchBTCPrice();
    const message = formatBTCPrice(btcData);

    if (loadingMsg && loadingMsg.message_id) {
      try {
        await api.deleteMessage({
          chat_id: callbackQuery.message.chat.id,
          message_id: loadingMsg.message_id
        });
      } catch (_) {}
    }

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: message,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Refresh', callback_data: 'rate_btc' }
          ],
          [
            { text: 'Back', callback_data: 'get_rates' }
          ]
        ]
      }
    });
  } catch (error) {
    console.error('Error handling BTC rate:', error);
    if (loadingMsg && loadingMsg.message_id) {
      try {
        await api.deleteMessage({
          chat_id: callbackQuery.message.chat.id,
          message_id: loadingMsg.message_id
        });
      } catch (_) {}
    }
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: '❌ Failed to fetch Bitcoin price. Please try again later.',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Back', callback_data: 'get_rates' }
          ]
        ]
      }
    });
  }
}

async function handlePostToUserChannel(callbackQuery, userId, data) {
  const parts = data.replace('news_user_channel_', '').split('_');
  const platformId = parts[0];
  const currentIndex = parseInt(parts[1]);

  const user = await getUserByTelegramId(userId);
  const platform = getPlatformById(platformId);

  // Migrate existing channels if needed
  await migrateUserChannels(userId);

  // Remove any duplicate channels
  await removeDuplicateChannels(userId);

  const userChannels = await getUserChannels(user.id);

  if (!user || userChannels.length === 0) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' No channels found. Please add a channel in settings first.',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Settings', callback_data: 'settings' }]
        ]
      }
    });
    return;
  }

  if (!platform) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Platform not found.',
    });
    return;
  }

  // If user has multiple channels, show channel selection
  if (userChannels.length > 1) {
    await showChannelSelectionForPost(callbackQuery, userId, platformId, currentIndex, userChannels);
    return;
  }

  // Single channel - post directly
  const telegramChannelId = userChannels[0].channel_id;
  const channelName = userChannels[0].channel_name || userChannels[0].channel_id;
  await postArticleToChannel(callbackQuery, userId, platformId, currentIndex, telegramChannelId, channelName);
}

async function showChannelSelectionForPost(callbackQuery, userId, platformId, currentIndex, userChannels) {
  const keyboard = [];
  for (const channel of userChannels) {
    const channelName = channel.channel_name || channel.channel_id;
    const typeLabel = channel.is_main ? ' (Main)' : (channel.is_test ? ' (Test)' : '');
    keyboard.push([
      { text: `${channelName}${typeLabel}`, callback_data: `post_chan:${channel.id}:${platformId}:${currentIndex}` }
    ]);
  }

  // Add "Post to All" button if user has more than 1 channel
  if (userChannels.length > 1) {
    keyboard.push([
      { text: 'Post to All Channels', callback_data: `post_to_all_${platformId}_${currentIndex}` }
    ]);
  }

  keyboard.push([
    { text: 'Cancel', callback_data: `news_skip_${platformId}_${currentIndex}` }
  ]);

  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: '📢 <b>Select Channel:</b>\n\nChoose which channel you want to post this article to:',
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

async function postArticleToChannel(callbackQuery, userId, platformId, currentIndex, telegramChannelId, channelName = null) {
  const user = await getUserByTelegramId(userId);
  const platform = getPlatformById(platformId);

  if (!platform) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Platform not found.',
    });
    return;
  }

  try {
    const articles = await fetchRSSFeed(platform.url, platform.name);

    if (currentIndex >= articles.length) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' Article no longer available.',
      });
      return;
    }

    const article = articles[currentIndex];

    // Use the selected channel name for attribution
    let userChannelLink = null;
    if (channelName) {
      userChannelLink = formatChannelHandle(channelName);
    } else if (user && user.channel_name) {
      userChannelLink = formatChannelHandle(user.channel_name);
    } else if (user && user.channel_id) {
      userChannelLink = formatChannelHandle(user.channel_id);
    }

    const showSourceLink = user?.show_source_link === 1;
    const useDotPunctuation = user?.use_dot_punctuation === 1;
    const articleText = await formatNewsArticle(article, userChannelLink, showSourceLink, useDotPunctuation, userId);

    // Track the post and prepare reaction buttons
    const createdPost = await createPost(user.id, telegramChannelId, articleText, article.category || 'news', platform.name, article.video || article.image);
    const reactionKeyboard = createdPost ? buildPostReactionKeyboard(createdPost.id) : null;
    const postMarkup = reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined;

    // Post to the channel
    if (article.video) {
      try {
        await api.sendVideo({
          chat_id: telegramChannelId,
          video: article.video,
          caption: articleText,
          parse_mode: 'HTML',
          reply_markup: postMarkup
        });
      } catch (videoError) {
        console.error('Failed to send video to channel, falling back to image:', videoError.message);
        if (article.image) {
          try {
            await api.sendPhoto({
              chat_id: telegramChannelId,
              photo: article.image,
              caption: articleText,
              parse_mode: 'HTML',
              reply_markup: postMarkup
            });
          } catch (photoError) {
            console.error('Failed to send photo to channel, falling back to text:', photoError.message);
            await api.sendMessage({
              chat_id: telegramChannelId,
              text: articleText,
              parse_mode: 'HTML',
              reply_markup: postMarkup
            });
          }
        } else {
          await api.sendMessage({
            chat_id: telegramChannelId,
            text: articleText,
            parse_mode: 'HTML',
            reply_markup: postMarkup
          });
        }
      }
    } else if (article.image) {
      try {
        await api.sendPhoto({
          chat_id: telegramChannelId,
          photo: article.image,
          caption: articleText,
          parse_mode: 'HTML',
          reply_markup: postMarkup
        });
      } catch (photoError) {
        console.error('Failed to send photo to channel, falling back to text:', photoError.message);
        await api.sendMessage({
          chat_id: telegramChannelId,
          text: articleText,
          parse_mode: 'HTML',
          reply_markup: postMarkup
        });
      }
    } else {
      await api.sendMessage({
        chat_id: telegramChannelId,
        text: articleText,
        parse_mode: 'HTML',
        reply_markup: postMarkup
      });
    }

    // Confirm to the user
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Posted to your channel!',
    });

    // Show next article
    await showNextArticle(callbackQuery, platformId, currentIndex);

  } catch (error) {
    console.error('Error posting article to user channel:', error);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ` Failed to post article: ${error.message}`,
    });
  }
}

async function handlePostToUserTestChannel(callbackQuery, userId, data) {
  const parts = data.replace('news_user_test_channel_', '').split('_');
  const platformId = parts[0];
  const currentIndex = parseInt(parts[1]);

  const user = await getUserByTelegramId(userId);
  const platform = getPlatformById(platformId);

  if (!user || !user.test_channel_id) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Test channel not found. Please configure your test channel in settings.',
    });
    return;
  }

  if (!platform) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Platform not found.',
    });
    return;
  }

  try {
    const articles = await fetchRSSFeed(platform.url, platform.name);

    if (currentIndex >= articles.length) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' Article no longer available.',
      });
      return;
    }

    const article = articles[currentIndex];

    // Get user channel link for content creator attribution
    let userChannelLink = null;
    if (user && user.channel_name) {
      userChannelLink = formatChannelHandle(user.channel_name);
    } else if (user && user.channel_id) {
      userChannelLink = formatChannelHandle(user.channel_id);
    }

    const showSourceLink = user?.show_source_link === 1;
    const useDotPunctuation = user?.use_dot_punctuation === 1;
    const articleText = await formatNewsArticle(article, userChannelLink, showSourceLink, useDotPunctuation, userId);

    // Track the post and prepare reaction buttons
    const createdPost = await createPost(user.id, user.test_channel_id, articleText, article.category || 'news', platform.name, article.video || article.image);
    const reactionKeyboard = createdPost ? buildPostReactionKeyboard(createdPost.id) : null;
    const postMarkup = reactionKeyboard ? { inline_keyboard: reactionKeyboard } : undefined;

    // Post to the user's test channel
    if (article.video) {
      try {
        await api.sendVideo({
          chat_id: user.test_channel_id,
          video: article.video,
          caption: articleText,
          parse_mode: 'HTML',
          reply_markup: postMarkup,
        });
      } catch (videoError) {
        console.error('Failed to send video to test channel, falling back to image:', videoError.message);
        if (article.image) {
          try {
            await api.sendPhoto({
              chat_id: user.test_channel_id,
              photo: article.image,
              caption: articleText,
              parse_mode: 'HTML',
              reply_markup: postMarkup,
            });
          } catch (photoError) {
            console.error('Failed to send photo to test channel, falling back to text:', photoError.message);
            await api.sendMessage({
              chat_id: user.test_channel_id,
              text: articleText,
              parse_mode: 'HTML',
              reply_markup: postMarkup,
            });
          }
        } else {
          await api.sendMessage({
            chat_id: user.test_channel_id,
            text: articleText,
            parse_mode: 'HTML',
            reply_markup: postMarkup,
          });
        }
      }
    } else if (article.image) {
      try {
        await api.sendPhoto({
          chat_id: user.test_channel_id,
          photo: article.image,
          caption: articleText,
          parse_mode: 'HTML',
          reply_markup: postMarkup,
        });
      } catch (photoError) {
        console.error('Failed to send photo to test channel, falling back to text:', photoError.message);
        await api.sendMessage({
          chat_id: user.test_channel_id,
          text: articleText,
          parse_mode: 'HTML',
          reply_markup: postMarkup,
        });
      }
    } else {
      await api.sendMessage({
        chat_id: user.test_channel_id,
        text: articleText,
        parse_mode: 'HTML',
        reply_markup: postMarkup,
      });
    }

    // Confirm to the user
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Posted to your test channel!',
    });

  } catch (error) {
    console.error('Error posting article to user test channel:', error);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ` Failed to post article: ${error.message}`,
    });
  }

  // Show next article
  await showNextArticle(callbackQuery, platformId, currentIndex);
}

async function handleManageChannels(callbackQuery, userId) {
  const user = await getUserByTelegramId(userId);
  const channels = await getUserChannels(user.id);

  if (channels.length === 0) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Manage Channels\n\nYou have no channels yet. Add your first channel to get started!',
      reply_markup: {
        inline_keyboard: [
          [
            { text: ' Add Channel', callback_data: 'add_channel' }
          ],
          [
            { text: 'Back', callback_data: 'settings' }
          ]
        ]
      }
    });
    return;
  }

  const keyboard = [];
  for (const channel of channels) {
    const channelName = channel.channel_name || channel.channel_id;
    const typeLabel = channel.is_main ? ' (Main)' : (channel.is_test ? ' (Test)' : '');
    keyboard.push([
      { text: `${channelName}${typeLabel}`, callback_data: `channel_info_${channel.id}` }
    ]);
  }

  keyboard.push([
    { text: ' Add New Channel', callback_data: 'add_channel' }
  ]);
  keyboard.push([
    { text: 'Back', callback_data: 'settings' }
  ]);

  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: `Manage Channels\n\nYou have ${channels.length} channel(s):`,
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

async function handleAddChannelStart(callbackQuery, userId) {
  const user = await getUserByTelegramId(userId);
  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: '📢 <b>Add New Channel or Group</b>\n\nTap <b>"📢 Choose Channel"</b> below to pick directly from your channels, or send your channel username (e.g., <code>@yourchannel</code>), link, or forward a message.',
    parse_mode: 'HTML',
    reply_markup: {
      keyboard: [
        [
          {
            text: 'Choose My Channel',
            request_chat: {
              request_id: 3,
              chat_is_channel: true,
              chat_is_created: true,
              request_title: true,
              request_username: true
            }
          },
          {
            text: 'Choose My Group',
            request_chat: {
              request_id: 4,
              chat_is_channel: false,
              chat_is_created: true,
              request_title: true,
              request_username: true
            }
          }
        ]
      ],
      resize_keyboard: true,
      one_time_keyboard: true
    }
  });
  await setPendingChannelAdd(userId, 'waiting', null);
}

async function handleDeleteChannel(callbackQuery, userId, channelId) {
  const channel = await getUserChannelById(channelId);
  if (!channel) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Channel not found.',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Back', callback_data: 'manage_channels' }]
        ]
      }
    });
    return;
  }

  await deleteUserChannel(channelId);
  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: ` Channel "${channel.channel_name || channel.channel_id}" has been removed.`,
    reply_markup: {
      inline_keyboard: [
        [{ text: 'Back', callback_data: 'manage_channels' }]
      ]
    }
  });
}

async function handleChannelInfo(callbackQuery, userId, channelId) {
  const channel = await getUserChannelById(channelId);
  if (!channel) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' Channel not found.',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Back', callback_data: 'manage_channels' }]
        ]
      }
    });
    return;
  }

  const channelName = channel.channel_name || channel.channel_id;
  const typeLabel = channel.is_main ? 'Main Channel' : (channel.is_test ? 'Test Channel' : 'Additional Channel');

  await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
    text: ` ${channelName}\n\nType: ${typeLabel}\nChannel ID: ${channel.channel_id}\nAdded: ${new Date(channel.created_at).toLocaleDateString()}`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Remove Channel', callback_data: `delete_channel_${channel.id}` }
        ],
        [
          { text: 'Back', callback_data: 'manage_channels' }
        ]
      ]
    }
  });
}

async function postArticleToAllChannels(callbackQuery, userId, platformId, currentIndex) {
  const user = await getUserByTelegramId(userId);
  const platform = getPlatformById(platformId);

  if (!platform) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Platform not found.',
    });
    return;
  }

  // Migrate and clean up channels
  await migrateUserChannels(userId);
  await removeDuplicateChannels(userId);

  const userChannels = await getUserChannels(user.id);

  if (!user || userChannels.length === 0) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ' No channels found. Please add a channel in settings first.',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Settings', callback_data: 'settings' }]
        ]
      }
    });
    return;
  }

  try {
    const articles = await fetchRSSFeed(platform.url, platform.name);

    if (currentIndex >= articles.length) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ' Article no longer available.',
      });
      return;
    }

    const article = articles[currentIndex];

    // Get user channel link for content creator attribution
    let userChannelLink = null;
    if (user && user.channel_name) {
      userChannelLink = formatChannelHandle(user.channel_name);
    } else if (user && user.channel_id) {
      userChannelLink = formatChannelHandle(user.channel_id);
    }

    const showSourceLink = user?.show_source_link === 1;
    const useDotPunctuation = user?.use_dot_punctuation === 1;
    const articleText = await formatNewsArticle(article, userChannelLink, showSourceLink, useDotPunctuation, userId);

    // Post to all channels
    let successCount = 0;
    let failCount = 0;

    for (const channel of userChannels) {
      try {
        if (article.video) {
          try {
            await api.sendVideo({
              chat_id: channel.channel_id,
              video: article.video,
              caption: articleText,
              parse_mode: 'HTML',
            });
            successCount++;
          } catch (videoError) {
            console.error('Failed to send video to channel, falling back to image:', videoError.message);
            if (article.image) {
              try {
                await api.sendPhoto({
                  chat_id: channel.channel_id,
                  photo: article.image,
                  caption: articleText,
                  parse_mode: 'HTML',
                });
                successCount++;
              } catch (photoError) {
                console.error('Failed to send photo to channel, falling back to text:', photoError.message);
                await api.sendMessage({
                  chat_id: channel.channel_id,
                  text: articleText,
                  parse_mode: 'HTML',
                });
                successCount++;
              }
            } else {
              await api.sendMessage({
                chat_id: channel.channel_id,
                text: articleText,
                parse_mode: 'HTML',
              });
              successCount++;
            }
          }
        } else if (article.image) {
          try {
            await api.sendPhoto({
              chat_id: channel.channel_id,
              photo: article.image,
              caption: articleText,
              parse_mode: 'HTML',
            });
            successCount++;
          } catch (photoError) {
            console.error('Failed to send photo to channel, falling back to text:', photoError.message);
            await api.sendMessage({
              chat_id: channel.channel_id,
              text: articleText,
              parse_mode: 'HTML',
            });
            successCount++;
          }
        } else {
          await api.sendMessage({
            chat_id: channel.channel_id,
            text: articleText,
            parse_mode: 'HTML',
          });
          successCount++;
        }

        // Track the post for each channel
        await createPost(user.id, channel.channel_id, articleText, article.category || 'news', platform.name, article.video || article.image);
      } catch (error) {
        console.error(`Failed to post to channel ${channel.channel_id}:`, error);
        failCount++;
      }
    }

    // Confirm to the user
    if (failCount === 0) {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: ` Posted to all ${successCount} channel(s)!`,
      });
    } else {
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: `⚠️ Posted to ${successCount} channel(s), failed on ${failCount} channel(s).`,
      });
    }

    // Show next article
    await showNextArticle(callbackQuery, platformId, currentIndex);

  } catch (error) {
    console.error('Error posting article to all channels:', error);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: ` Failed to post article: ${error.message}`,
    });
  }
}

async function handleTranslate(callbackQuery, userId, data) {
  const cleanData = data.replace(/^news_(?:direct|translate)_/, '');
  const parts = cleanData.split('_');
  let targetLang = 'am';
  let platformId = '';
  let currentIndex = 0;

  if (['am', 'ti', 'om'].includes(parts[0])) {
    targetLang = parts[0];
    platformId = parts.slice(1, -1).join('_');
    currentIndex = parseInt(parts[parts.length - 1], 10);
  } else {
    platformId = parts.slice(0, -1).join('_');
    currentIndex = parseInt(parts[parts.length - 1], 10);
  }

  const langInfo = SUPPORTED_LANGUAGES[targetLang] || SUPPORTED_LANGUAGES.am;
  const user = await getUserByTelegramId(userId);
  let platform = getPlatformById(platformId);

  // Handle custom sources
  if (!platform && platformId.startsWith('custom_')) {
    const customSourceId = parseInt(platformId.replace('custom_', ''));
    const customSources = user ? await getCustomSources(user.id) : [];
    const customSource = customSources.find(s => s.id === customSourceId);
    if (customSource) {
      platform = {
        id: platformId,
        name: customSource.source_name,
        category: 'custom',
        url: customSource.source_url,
        isCustom: true
      };
    }
  }

  if (!platform) {
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: 'Platform not found.',
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Back', callback_data: 'get_news' }
          ]
        ]
      }
    });
    return;
  }

  try {
    // Show loading message
    const loadingMessage = await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `🔄 Translating directly to ${langInfo.name} (exact content)...`,
    });

    // Fetch the article
    const articles = await fetchRSSFeed(platform.url, platform.name);
    const article = articles[currentIndex];

    if (!article) {
      await api.deleteMessage({
        chat_id: callbackQuery.message.chat.id,
        message_id: loadingMessage.message_id,
      });
      await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
        text: 'Article not found.',
        reply_markup: {
          inline_keyboard: [
            [
              { text: 'Back', callback_data: 'get_news' }
            ]
          ]
        }
      });
      return;
    }

    const isOwner = userId === OWNER_CHAT_ID;

    // Get user channel link for attribution
    let userChannelLink = null;
    if (isOwner) {
      userChannelLink = '@true_feed';
    } else if (user && user.user_type !== 'guest') {
      const userChannels = await getUserChannels(user.id);
      if (userChannels.length > 0) {
        const mainChannel = userChannels.find(c => c.is_main === 1) || userChannels[0];
        const rawName = mainChannel.channel_name || mainChannel.channel_id;
        userChannelLink = formatChannelHandle(rawName);
      }
    }

    const showSourceLink = user?.show_source_link === 1;

    // Direct translation: translate title and description directly without restructuring
    const cleanTitle = (article.title || '').replace(/<[^>]*>/g, '').trim();
    const cleanDesc = (article.description || article.content || '').replace(/<[^>]*>/g, '').trim();

    const translatedTitle = await directTranslateToLanguage(cleanTitle, targetLang);
    const translatedDesc = await directTranslateToLanguage(cleanDesc, targetLang);

    let directFormattedText = `<b>${translatedTitle}</b>\n\n${translatedDesc}`;
    if (showSourceLink && article.link) {
      directFormattedText += `\n\n<a href="${article.link}">${article.platform || 'Source'}</a>`;
    }
    if (userChannelLink && userChannelLink.startsWith('@')) {
      directFormattedText += `\n\n${userChannelLink}`;
    }

    // Save as pending edit so posting uses this exact direct translation
    const editId = await savePendingEdit(userId, directFormattedText, article.image);

    // Delete loading message
    await api.deleteMessage({
      chat_id: callbackQuery.message.chat.id,
      message_id: loadingMessage.message_id,
    });

    // Determine keyboard based on user type
    let keyboard;
    if (isOwner) {
      keyboard = [
        [
          { text: 'TrueFeed', callback_data: `post_edit_truefeed:${editId}` },
          { text: 'Test', callback_data: `post_edit_test:${editId}` }
        ],
        [
          { text: 'Edit', callback_data: `news_edit_${platformId}_${currentIndex}` },
          { text: 'Skip', callback_data: `news_skip_${platformId}_${currentIndex}` }
        ],
        [
          { text: 'Back', callback_data: 'get_news' }
        ]
      ];
    } else if (user?.user_type === 'guest') {
      keyboard = [
        [
          { text: 'Edit', callback_data: `news_edit_${platformId}_${currentIndex}` },
          { text: 'Skip', callback_data: `news_skip_${platformId}_${currentIndex}` }
        ],
        [
          { text: 'Back', callback_data: 'get_news' }
        ]
      ];
    } else {
      await migrateUserChannels(userId);
      await removeDuplicateChannels(userId);
      const userChannels = await getUserChannels(user.id);

      keyboard = [];
      if (userChannels && userChannels.length > 0) {
        for (const channel of userChannels) {
          const channelName = channel.channel_name || channel.channel_id;
          const typeLabel = channel.is_main ? ' (Main)' : (channel.is_test ? ' (Test)' : '');
          keyboard.push([
            { text: `${channelName}${typeLabel}`, callback_data: `post_edit_channel:${editId}:${channel.id}` }
          ]);
        }
        if (userChannels.length > 1) {
          keyboard.push([
            { text: 'Post to All Channels', callback_data: `post_edit_all:${editId}` }
          ]);
        }
      } else {
        keyboard.push([
          { text: 'Post to Channel', callback_data: `post_edit_user_main:${editId}` }
        ]);
      }
      keyboard.push([
        { text: 'Edit', callback_data: `news_edit_${platformId}_${currentIndex}` },
        { text: 'Skip', callback_data: `news_skip_${platformId}_${currentIndex}` }
      ]);
      keyboard.push([
        { text: 'Back', callback_data: 'get_news' }
      ]);
    }

    // Send with video if available, otherwise image, otherwise just text
    if (article.video) {
      try {
        await api.sendVideo({
          chat_id: callbackQuery.message.chat.id,
          video: article.video,
          caption: directFormattedText,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: keyboard
          }
        });
        return;
      } catch (videoError) {
        console.error('Failed to send video, falling back to image:', videoError.message);
      }
    }

    if (article.image) {
      try {
        await api.sendPhoto({
          chat_id: callbackQuery.message.chat.id,
          photo: article.image,
          caption: directFormattedText,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: keyboard
          }
        });
        return;
      } catch (photoError) {
        console.error('Failed to send photo, falling back to text:', photoError.message);
      }
    }

    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: directFormattedText,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: keyboard
      }
    });

  } catch (error) {
    console.error('Error translating article:', error);
    await editOrReply(callbackQuery, {
    chat_id: callbackQuery.message.chat.id,
      text: `❌ Translation failed: ${error.message}`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Back', callback_data: 'get_news' }
          ]
        ]
      }
    });
  }
}

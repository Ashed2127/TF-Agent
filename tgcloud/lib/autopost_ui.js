import { api } from 'sdk';
import { NEWS_CATEGORIES, NEWS_PLATFORMS } from './news.js';
import { getCustomSources, getAutoPostSchedule, getAutoPostSchedules, getUserByTelegramId, getUserChannels, createAutoPostSchedule, updateAutoPostSchedule } from './database.js';
import { parseAutoPostPlatforms } from './autopost_platforms.js';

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
      if (!err.includes('message is not modified')) {
        try {
          await api.deleteMessage({
            chat_id: callbackQuery.message.chat.id,
            message_id: callbackQuery.message.message_id
          });
        } catch (_) {}
        return await api.sendMessage(options);
      }
      return null;
    }
  }
  return await api.sendMessage(options);
}


export async function showAutoPostIntervalPicker(chatId, channelId, isUpdate = false, callbackQuery = null) {
  const prefix = isUpdate ? 'update_auto_post' : 'setup_auto_post';
  const customPrefix = isUpdate ? 'custom_auto_post_update' : 'custom_auto_post_setup';

  const keyboard = [
    [
      { text: '⏱️ 1 min', callback_data: `${prefix}_${channelId}_0.01666667` },
      { text: '2 hr', callback_data: `${prefix}_${channelId}_2` }
    ],
    [
      { text: '4 hr', callback_data: `${prefix}_${channelId}_4` },
      { text: '7 hr', callback_data: `${prefix}_${channelId}_7` }
    ],
    [
      { text: '⚙️ Custom Interval', callback_data: `${customPrefix}_${channelId}` }
    ],
    [
      { text: '« Back', callback_data: isUpdate ? 'auto_post' : 'ap_sel_chn' }
    ]
  ];

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `⏱️ <b>Auto Post Interval</b>\n\nChannel: <code>${channelId}</code>\n\nChoose how often you want new content to be automatically posted:`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

export async function showAutoPostCategoryPicker(chatId, channelId, intervalHours, isUpdate = false, callbackQuery = null) {
  const userSchedule = await getAutoPostSchedule(chatId);
  const actionPrefix = isUpdate ? 'ap_up_cat' : 'ap_st_cat';

  const keyboard = [];
  for (let i = 0; i < NEWS_CATEGORIES.length; i += 3) {
    const row = [];
    for (let j = 0; j < 3 && i + j < NEWS_CATEGORIES.length; j++) {
      row.push({
        text: NEWS_CATEGORIES[i + j].name,
        callback_data: `${actionPrefix}_${channelId}_${intervalHours}_${NEWS_CATEGORIES[i + j].id}`
      });
    }
    keyboard.push(row);
  }

  // Check for custom sources
  const customSources = await getCustomSources(chatId);
  if (customSources && customSources.length > 0) {
    keyboard.push([
      { 
        text: `⭐ My Sources (${customSources.length})`, 
        callback_data: `${actionPrefix}_${channelId}_${intervalHours}_custom` 
      }
    ]);
  }

  keyboard.push([
    { text: '🌐 All News Platforms', callback_data: `${actionPrefix}_${channelId}_${intervalHours}_all` }
  ]);

  keyboard.push([
    { text: 'Cancel', callback_data: 'auto_post' }
  ]);

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `📡 <b>Select Content Source Category:</b>\n\nChoose the category of platforms for your automated posts. You can pick multiple platforms across categories:`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

// Ensures a news auto-post schedule row exists and matches the chosen
// channel/interval. The schedule row itself stores the selected platforms,
// so multi-select state survives across picker screens without extra state.
async function ensureAutoPostSchedule(userId, channelId, intervalHours) {
  let schedule = await getAutoPostSchedule(userId, 'news');
  if (!schedule) {
    const user = await getUserByTelegramId(userId);
    if (!user) return null;
    schedule = await createAutoPostSchedule(user.id, channelId, intervalHours, null, null, 'news', null);
    await updateAutoPostSchedule(schedule.id, undefined, undefined, false);
    return schedule;
  }

  const sameChannel = schedule.channel_id === channelId;
  const sameInterval = Math.abs(Number(schedule.interval_hours) - Number(intervalHours)) < 1e-9;
  if (!sameChannel || !sameInterval) {
    schedule = await updateAutoPostSchedule(schedule.id, channelId, intervalHours, undefined) || schedule;
  }
  return schedule;
}

export async function showAutoPostPlatformPicker(chatId, userId, channelId, intervalHours, catId, isUpdate = false, callbackQuery = null) {
  const schedule = await ensureAutoPostSchedule(userId, channelId, intervalHours);
  if (!schedule) return;

  const selected = new Set(parseAutoPostPlatforms(schedule.source_platform));
  let platforms = [];

  if (catId === 'custom') {
    const customSources = await getCustomSources(userId);
    platforms = customSources.map(s => ({
      id: `custom_${s.id}`,
      name: `⭐ ${s.source_name}`
    }));
  } else if (catId === 'all') {
    platforms = NEWS_PLATFORMS;
  } else {
    platforms = NEWS_PLATFORMS.filter(p => p.category === catId);
  }

  const keyboard = [];
  for (let i = 0; i < platforms.length; i += 2) {
    const row = [];
    const p1 = platforms[i];
    row.push({
      text: `${selected.has(p1.id) ? '✅ ' : ''}${p1.name}`,
      callback_data: `ap_ptog_${catId}:${p1.id}`
    });
    if (i + 1 < platforms.length) {
      const p2 = platforms[i + 1];
      row.push({
        text: `${selected.has(p2.id) ? '✅ ' : ''}${p2.name}`,
        callback_data: `ap_ptog_${catId}:${p2.id}`
      });
    }
    keyboard.push(row);
  }

  keyboard.push([
    { text: `✅ Done (${selected.size} selected)`, callback_data: 'ap_pdone' }
  ]);

  keyboard.push([
    { text: '« Back to Categories', callback_data: `${isUpdate ? 'ap_up_back' : 'ap_st_back'}_${channelId}_${intervalHours}` },
    { text: 'Cancel', callback_data: 'ap_cancel' }
  ]);

  const catObj = NEWS_CATEGORIES.find(c => c.id === catId);
  const catName = catObj ? catObj.name : (catId === 'custom' ? 'My Sources' : 'All Platforms');

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `📰 <b>${catName}</b>\n\nTap platforms to select or deselect them. You can add platforms from multiple categories — selected: <b>${selected.size}</b>`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

export async function showAutoPostLanguagePicker(chatId, isUpdate = false, callbackQuery = null) {
  const schedule = await getAutoPostSchedule(chatId, 'news');
  const selectedCount = schedule ? parseAutoPostPlatforms(schedule.source_platform).length : 0;

  const keyboard = [
    [
      { text: '🇪🇹 አማርኛ (Amharic)', callback_data: 'ap_nlang_am' },
      { text: '🇪🇹 ትግርኛ (Tigrinya)', callback_data: 'ap_nlang_ti' }
    ],
    [
      { text: '🇪🇹 Afaan Oromoo', callback_data: 'ap_nlang_om' },
      { text: '🇬🇧 English (Original)', callback_data: 'ap_nlang_en' }
    ],
    [
      { text: '« Back to Auto Post', callback_data: 'auto_post' }
    ]
  ];

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `🌐 <b>Select Translation Language:</b>\n\nChoose the target language for auto-posted articles. Selected sources: <b>${selectedCount}</b>`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

// ---- Schedule-id-driven pickers (multi-channel auto post) ----
// Each news auto-post schedule row stores its own channel/interval/platform
// selection, so every picker below operates on a specific schedule id.

export async function showAutoPostAddChannelPicker(chatId, userId, callbackQuery = null) {
  const user = await getUserByTelegramId(userId);
  const userChannels = user ? await getUserChannels(user.id) : [];
  const schedules = user ? await getAutoPostSchedules(user.id, 'news') : [];
  // Draft schedules (unfinished setup) act as the multi-select state
  const drafts = new Set(schedules.filter(s => !s.target_lang).map(s => s.channel_id));

  const keyboard = userChannels.map(c => [{
    text: `${drafts.has(c.channel_id) ? '✅ ' : '📢 '}${c.channel_name || c.channel_id}`,
    callback_data: `ap_nch_${c.channel_id}`
  }]);
  keyboard.push([{ text: `✅ Done (${drafts.size} selected)`, callback_data: 'ap_ndone' }]);
  keyboard.push([{ text: '➕ Add Channel', callback_data: 'add_channel' }]);
  keyboard.push([{ text: '« Back', callback_data: 'auto_post' }]);

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `📢 <b>Add Auto Post — Select Channels</b>\n\nTap channels to select or deselect them — you can auto post to multiple channels at once. Selected: <b>${drafts.size}</b>`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function showGroupAutoPostIntervalPicker(chatId, count, callbackQuery = null) {
  const keyboard = [
    [
      { text: '⏱️ 1 min', callback_data: 'ap_givl_0.01666667' },
      { text: '2 hr', callback_data: 'ap_givl_2' }
    ],
    [
      { text: '4 hr', callback_data: 'ap_givl_4' },
      { text: '7 hr', callback_data: 'ap_givl_7' }
    ],
    [
      { text: '⚙️ Custom Interval', callback_data: 'ap_gci' }
    ],
    [
      { text: '« Back', callback_data: 'auto_post' }
    ]
  ];

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `⏱️ <b>Auto Post Interval</b>\n\nThis interval will apply to all <b>${count}</b> selected channel${count === 1 ? '' : 's'}.\n\nChoose how often new content should be automatically posted:`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function showGroupCategoryPicker(chatId, count, callbackQuery = null) {
  const keyboard = [];
  for (let i = 0; i < NEWS_CATEGORIES.length; i += 3) {
    const row = [];
    for (let j = 0; j < 3 && i + j < NEWS_CATEGORIES.length; j++) {
      row.push({ text: NEWS_CATEGORIES[i + j].name, callback_data: `ap_gcat_${NEWS_CATEGORIES[i + j].id}` });
    }
    keyboard.push(row);
  }
  keyboard.push([{ text: '🌐 All News Platforms', callback_data: 'ap_gcat_all' }]);
  keyboard.push([
    { text: '« Back', callback_data: 'auto_post' },
    { text: 'Cancel', callback_data: 'ap_gcancel' }
  ]);

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `📡 <b>Select Content Source Category:</b>\n\nApplies to all <b>${count}</b> selected channels. Choose a category, then pick one or more platforms — you can add platforms across categories:`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function showGroupPlatformPicker(chatId, userId, catId, selectedIds, callbackQuery = null) {
  const selected = new Set(selectedIds || []);
  let platforms = [];

  if (catId === 'custom') {
    const user = await getUserByTelegramId(userId);
    const customSources = user ? await getCustomSources(user.id) : [];
    platforms = customSources.map(s => ({ id: `custom_${s.id}`, name: `⭐ ${s.source_name}` }));
  } else if (catId === 'all') {
    platforms = NEWS_PLATFORMS;
  } else {
    platforms = NEWS_PLATFORMS.filter(p => p.category === catId);
  }

  const keyboard = [];
  for (let i = 0; i < platforms.length; i += 2) {
    const row = [];
    const p1 = platforms[i];
    row.push({
      text: `${selected.has(p1.id) ? '✅ ' : ''}${p1.name}`,
      callback_data: `ap_gtog_${catId}:${p1.id}`
    });
    if (i + 1 < platforms.length) {
      const p2 = platforms[i + 1];
      row.push({
        text: `${selected.has(p2.id) ? '✅ ' : ''}${p2.name}`,
        callback_data: `ap_gtog_${catId}:${p2.id}`
      });
    }
    keyboard.push(row);
  }

  keyboard.push([{ text: `✅ Done (${selected.size} selected)`, callback_data: 'ap_gpdone' }]);
  keyboard.push([
    { text: '« Back to Categories', callback_data: 'ap_gcatback' },
    { text: 'Cancel', callback_data: 'ap_gcancel' }
  ]);

  const catObj = NEWS_CATEGORIES.find(c => c.id === catId);
  const catName = catObj ? catObj.name : (catId === 'custom' ? 'My Sources' : 'All Platforms');

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `📰 <b>${catName}</b>\n\nTap platforms to select or deselect them — the same sources apply to every selected channel. Selected: <b>${selected.size}</b>`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function showGroupLanguagePicker(chatId, count, callbackQuery = null) {
  const keyboard = [
    [
      { text: '🇪🇹 አማርኛ (Amharic)', callback_data: 'ap_glang_am' },
      { text: '🇪🇹 ትግርኛ (Tigrinya)', callback_data: 'ap_glang_ti' }
    ],
    [
      { text: '🇪🇹 Afaan Oromoo', callback_data: 'ap_glang_om' },
      { text: '🇬🇧 English (Original)', callback_data: 'ap_glang_en' }
    ],
    [
      { text: '« Back', callback_data: 'auto_post' }
    ]
  ];

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `🌐 <b>Select Translation Language:</b>\n\nApplies to all <b>${count}</b> selected channels.`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function showScheduleCategoryPicker(chatId, schedule, callbackQuery = null) {
  const customSources = await getCustomSources(schedule.user_id);
  const sid = schedule.id;

  const keyboard = [];
  for (let i = 0; i < NEWS_CATEGORIES.length; i += 3) {
    const row = [];
    for (let j = 0; j < 3 && i + j < NEWS_CATEGORIES.length; j++) {
      row.push({ text: NEWS_CATEGORIES[i + j].name, callback_data: `ap_cat_${sid}:${NEWS_CATEGORIES[i + j].id}` });
    }
    keyboard.push(row);
  }
  if (customSources && customSources.length > 0) {
    keyboard.push([{ text: `⭐ My Sources (${customSources.length})`, callback_data: `ap_cat_${sid}:custom` }]);
  }
  keyboard.push([{ text: '🌐 All News Platforms', callback_data: `ap_cat_${sid}:all` }]);
  keyboard.push([{ text: '« Back to Auto Post', callback_data: 'auto_post' }]);

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `📡 <b>Select Content Source Category:</b>\n\nChannel: <code>${schedule.channel_id}</code>\nChoose a category, then pick one or more platforms. You can add platforms across categories:`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function showSchedulePlatformPicker(chatId, userId, schedule, catId, callbackQuery = null) {
  const sid = schedule.id;
  const selected = new Set(parseAutoPostPlatforms(schedule.source_platform));
  let platforms = [];

  if (catId === 'custom') {
    const customSources = await getCustomSources(schedule.user_id);
    platforms = customSources.map(s => ({ id: `custom_${s.id}`, name: `⭐ ${s.source_name}` }));
  } else if (catId === 'all') {
    platforms = NEWS_PLATFORMS;
  } else {
    platforms = NEWS_PLATFORMS.filter(p => p.category === catId);
  }

  const keyboard = [];
  for (let i = 0; i < platforms.length; i += 2) {
    const row = [];
    const p1 = platforms[i];
    row.push({
      text: `${selected.has(p1.id) ? '✅ ' : ''}${p1.name}`,
      callback_data: `ap_ptog_${sid}:${catId}:${p1.id}`
    });
    if (i + 1 < platforms.length) {
      const p2 = platforms[i + 1];
      row.push({
        text: `${selected.has(p2.id) ? '✅ ' : ''}${p2.name}`,
        callback_data: `ap_ptog_${sid}:${catId}:${p2.id}`
      });
    }
    keyboard.push(row);
  }

  keyboard.push([{ text: `✅ Done (${selected.size} selected)`, callback_data: `ap_pdone_${sid}` }]);
  keyboard.push([
    { text: '« Back to Categories', callback_data: `ap_bcat_${sid}` },
    { text: 'Cancel', callback_data: `ap_pcx_${sid}` }
  ]);

  const catObj = NEWS_CATEGORIES.find(c => c.id === catId);
  const catName = catObj ? catObj.name : (catId === 'custom' ? 'My Sources' : 'All Platforms');

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `📰 <b>${catName}</b>\n\nChannel: <code>${schedule.channel_id}</code>\nTap platforms to select or deselect them. Selected: <b>${selected.size}</b>`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function showScheduleLanguagePicker(chatId, schedule, callbackQuery = null) {
  const selectedCount = parseAutoPostPlatforms(schedule.source_platform).length;
  const sid = schedule.id;

  const keyboard = [
    [
      { text: '🇪🇹 አማርኛ (Amharic)', callback_data: `ap_nlang_${sid}:am` },
      { text: '🇪🇹 ትግርኛ (Tigrinya)', callback_data: `ap_nlang_${sid}:ti` }
    ],
    [
      { text: '🇪🇹 Afaan Oromoo', callback_data: `ap_nlang_${sid}:om` },
      { text: '🇬🇧 English (Original)', callback_data: `ap_nlang_${sid}:en` }
    ],
    [
      { text: '« Back to Auto Post', callback_data: 'auto_post' }
    ]
  ];

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `🌐 <b>Select Translation Language:</b>\n\nChannel: <code>${schedule.channel_id}</code>\nSelected sources: <b>${selectedCount}</b>`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function showScheduleIntervalPicker(chatId, schedule, callbackQuery = null) {
  const sid = schedule.id;
  const keyboard = [
    [
      { text: '⏱️ 1 min', callback_data: `ap_sivl_${sid}:0.01666667` },
      { text: '2 hr', callback_data: `ap_sivl_${sid}:2` }
    ],
    [
      { text: '4 hr', callback_data: `ap_sivl_${sid}:4` },
      { text: '7 hr', callback_data: `ap_sivl_${sid}:7` }
    ],
    [
      { text: '⚙️ Custom Interval', callback_data: `ap_sci_${sid}` }
    ],
    [
      { text: '« Back', callback_data: 'auto_post' }
    ]
  ];

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `⏱️ <b>Change Auto Post Interval</b>\n\nChannel: <code>${schedule.channel_id}</code>\n\nChoose how often new content should be posted:`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: keyboard }
  });
}

export async function showRepetitiveIntervalPicker(chatId, channelId, isUpdate = false, callbackQuery = null) {
  const customPrefix = isUpdate ? 'custom_rep_task_update' : 'custom_rep_task_setup';
  const actionPrefix = isUpdate ? 'rep_up_ivl' : 'rep_st_ivl';

  const keyboard = [
    [
      { text: '⏱️ 1 min', callback_data: `${actionPrefix}_${channelId}_0.01666667` },
      { text: '30 min', callback_data: `${actionPrefix}_${channelId}_0.5` }
    ],
    [
      { text: '1 hr', callback_data: `${actionPrefix}_${channelId}_1` },
      { text: '2 hr', callback_data: `${actionPrefix}_${channelId}_2` }
    ],
    [
      { text: '4 hr', callback_data: `${actionPrefix}_${channelId}_4` },
      { text: '8 hr', callback_data: `${actionPrefix}_${channelId}_8` }
    ],
    [
      { text: '⚙️ Custom Interval', callback_data: `${customPrefix}_${channelId}` }
    ],
    [
      { text: '« Back', callback_data: isUpdate ? 'repetitive_task' : 'rep_sel_chn' }
    ]
  ];

  await editOrReply(callbackQuery, {
    chat_id: chatId,
    text: `⏱️ <b>Repetitive Task Interval</b>\n\nChannel: <code>${channelId}</code>\n\nChoose how often you want this repetitive message or reminder to be posted:`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: keyboard
    }
  });
}

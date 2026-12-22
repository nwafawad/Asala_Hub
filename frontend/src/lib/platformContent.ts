import type { Dictionary, Language } from '@/lib/dictionary';

export type BilingualText = {
  readonly en: string;
  readonly ar: string;
};

export type OverviewNavTabId =
  | 'adminDashboard'
  | 'userManagement'
  | 'cohorts'
  | 'help';

export type OverviewRoleId = 'student' | 'educator' | 'admin';

export interface OverviewRoleBlueprint {
  readonly id: OverviewRoleId;
  readonly title: BilingualText;
  readonly summary: BilingualText;
  readonly worksOffline: boolean;
}

export interface OverviewFlowStepBlueprint {
  readonly id: string;
  readonly actor: BilingualText;
  readonly title: BilingualText;
  readonly body: BilingualText;
}

export interface OverviewPointBlueprint {
  readonly id: string;
  readonly title: BilingualText;
  readonly body: BilingualText;
}

export interface OverviewNavLinkBlueprint {
  readonly tabId: OverviewNavTabId;
  readonly cohortsOnly?: boolean;
}

export interface PlatformOverviewBlueprint {
  readonly subtitle: BilingualText;
  readonly intro: BilingualText;
  readonly rolesSection: {
    readonly title: BilingualText;
    readonly items: readonly OverviewRoleBlueprint[];
  };
  readonly flowSection: {
    readonly title: BilingualText;
    readonly intro: BilingualText;
    readonly steps: readonly OverviewFlowStepBlueprint[];
  };
  readonly connectivitySection: {
    readonly title: BilingualText;
    readonly offlineTitle: BilingualText;
    readonly offlineItems: readonly BilingualText[];
    readonly onlineTitle: BilingualText;
    readonly onlineItems: readonly BilingualText[];
  };
  readonly behindTheScenesSection: {
    readonly title: BilingualText;
    readonly items: readonly OverviewPointBlueprint[];
  };
  readonly accessSection: {
    readonly withoutCohorts: {
      readonly title: BilingualText;
      readonly paragraphs: readonly BilingualText[];
    };
    readonly withCohorts: {
      readonly title: BilingualText;
      readonly paragraphs: readonly BilingualText[];
    };
  };
  readonly safetySection: {
    readonly title: BilingualText;
    readonly items: readonly OverviewPointBlueprint[];
  };
  readonly limitsSection: {
    readonly title: BilingualText;
    readonly items: readonly BilingualText[];
  };
  readonly nextSection: {
    readonly title: BilingualText;
    readonly body: BilingualText;
    readonly links: readonly OverviewNavLinkBlueprint[];
  };
}

export interface ResolvedOverviewRole {
  readonly id: OverviewRoleId;
  readonly title: string;
  readonly summary: string;
  readonly worksOffline: boolean;
}

export interface ResolvedOverviewFlowStep {
  readonly id: string;
  readonly number: number;
  readonly actor: string;
  readonly title: string;
  readonly body: string;
}

export interface ResolvedOverviewPoint {
  readonly id: string;
  readonly title: string;
  readonly body: string;
}

export interface ResolvedPlatformOverview {
  readonly subtitle: string;
  readonly intro: string;
  readonly rolesSection: {
    readonly title: string;
    readonly items: readonly ResolvedOverviewRole[];
  };
  readonly flowSection: {
    readonly title: string;
    readonly intro: string;
    readonly steps: readonly ResolvedOverviewFlowStep[];
  };
  readonly connectivitySection: {
    readonly title: string;
    readonly offlineTitle: string;
    readonly offlineItems: readonly string[];
    readonly onlineTitle: string;
    readonly onlineItems: readonly string[];
  };
  readonly behindTheScenesSection: {
    readonly title: string;
    readonly items: readonly ResolvedOverviewPoint[];
  };
  readonly accessSection: {
    readonly title: string;
    readonly paragraphs: readonly string[];
  };
  readonly safetySection: {
    readonly title: string;
    readonly items: readonly ResolvedOverviewPoint[];
  };
  readonly limitsSection: {
    readonly title: string;
    readonly items: readonly string[];
  };
  readonly nextSection: {
    readonly title: string;
    readonly body: string;
    readonly links: readonly OverviewNavTabId[];
  };
}

export const PLATFORM_OVERVIEW_BLUEPRINT: PlatformOverviewBlueprint = {
  subtitle: {
    en: 'What the platform is, who uses it and how work moves through it.',
    ar: 'ما هي المنصة، ومن يستخدمها، وكيف ينتقل العمل فيها.',
  },
  intro: {
    en: 'Asala Hub is a learning platform for Sudanese schools and universities where the internet is slow or often cut off. Teachers prepare lessons and grade work, and students study and answer assignments, even without a connection. Their work is saved on their own device first, then sent to your server when they reconnect. It runs in a web browser, in English and Arabic.',
    ar: 'منصة أصالة منصة تعليمية للمدارس والجامعات السودانية التي تعاني بطء الإنترنت أو كثرة انقطاعه. يُعدّ المعلّمون الدروس ويصحّحون الأعمال، ويدرس الطلاب ويحلّون التكليفات، حتى دون اتصال. يُحفظ العمل على جهاز صاحبه أولاً، ثم يُرسل إلى خادم مؤسستك عند عودة الاتصال. تعمل المنصة في المتصفح بالعربية والإنجليزية.',
  },
  rolesSection: {
    title: {
      en: 'Who does what',
      ar: 'من يقوم بماذا؟',
    },
    items: [
      {
        id: 'student',
        title: {
          en: 'Student',
          ar: 'الطالب',
        },
        summary: {
          en: 'Reads saved lessons, writes notes, takes quizzes and queues assignments offline.',
          ar: 'يقرأ الدروس المحفوظة ويدوّن الملاحظات ويحلّ الاختبارات القصيرة ويضيف التكليفات إلى طابور المزامنة دون اتصال.',
        },
        worksOffline: true,
      },
      {
        id: 'educator',
        title: {
          en: 'Teacher',
          ar: 'المعلّم',
        },
        summary: {
          en: 'Creates courses, lessons, quizzes, and assignments, and grades downloaded submissions offline.',
          ar: 'يُعدّ المقررات والدروس والاختبارات والتكليفات، ويقيّم التسليمات المحفوظة على جهازه دون اتصال.',
        },
        worksOffline: true,
      },
      {
        id: 'admin',
        title: {
          en: 'Administrator',
          ar: 'المسؤول',
        },
        summary: {
          en: 'Creates and imports accounts, resets passwords, suspends or reactivates users and reviews admin activity.',
          ar: 'ينشئ الحسابات ويستوردها، ويعيد تعيين كلمات المرور، ويوقف الحسابات أو يعيد تنشيطها، ويراجع الإجراءات الإدارية.',
        },
        worksOffline: false,
      },
    ],
  },
  flowSection: {
    title: {
      en: 'How work travels',
      ar: 'كيف ينتقل العمل؟',
    },
    intro: {
      en: 'Follow one assignment from the teacher to the final grade.',
      ar: 'تابع رحلة تكليف واحد من المعلّم حتى وصول الدرجة.',
    },
    steps: [
      {
        id: 'teacher-author',
        actor: {
          en: 'Teacher',
          ar: 'المعلّم',
        },
        title: {
          en: 'Creates an assignment',
          ar: 'يُعدّ التكليف',
        },
        body: {
          en: 'Writes it on their own device, even offline. It waits there until it can be sent.',
          ar: 'يكتبه على جهازه حتى دون اتصال، ويبقى محفوظاً عليه إلى أن يُرسل.',
        },
      },
      {
        id: 'teacher-sync',
        actor: {
          en: 'Server',
          ar: 'الخادم',
        },
        title: {
          en: 'Receives the assignment',
          ar: 'يستلم التكليف',
        },
        body: {
          en: 'Once the server accepts it, students with access to the course can get it.',
          ar: 'بعد أن يقبله الخادم، يستطيع الطلاب الذين يتاح لهم المقرر الحصول عليه.',
        },
      },
      {
        id: 'student-open',
        actor: {
          en: 'Student',
          ar: 'الطالب',
        },
        title: {
          en: 'Refreshes courses',
          ar: 'يحدّث المقررات',
        },
        body: {
          en: 'Does this while online, so the assignment is saved on their device.',
          ar: 'يفعل ذلك أثناء الاتصال حتى يُحفظ التكليف على جهازه.',
        },
      },
      {
        id: 'student-work',
        actor: {
          en: 'Student',
          ar: 'الطالب',
        },
        title: {
          en: 'Works offline',
          ar: 'يعمل دون اتصال',
        },
        body: {
          en: 'Writes an answer and submits it. The answer waits in the Sync Queue.',
          ar: 'يكتب إجابته ويسلّمها، فتنتظر في طابور المزامنة.',
        },
      },
      {
        id: 'student-sync',
        actor: {
          en: 'Server',
          ar: 'الخادم',
        },
        title: {
          en: 'Confirms delivery',
          ar: 'يؤكد الاستلام',
        },
        body: {
          en: 'When the student reconnects, the answer is sent. The server accepts it and gives a receipt.',
          ar: 'عند عودة الاتصال تُرسل الإجابة، فيقبلها الخادم ويصدر إيصالاً.',
        },
      },
      {
        id: 'grade-return',
        actor: {
          en: 'Teacher and student',
          ar: 'المعلّم والطالب',
        },
        title: {
          en: 'Grade comes back',
          ar: 'تعود الدرجة',
        },
        body: {
          en: 'The teacher grades the answer. After the grade syncs, it appears on the student’s device.',
          ar: 'يصحّح المعلّم الإجابة. وبعد مزامنة الدرجة تظهر على جهاز الطالب.',
        },
      },
    ],
  },
  connectivitySection: {
    title: {
      en: 'Online and offline',
      ar: 'العمل مع الاتصال وبدونه',
    },
    offlineTitle: {
      en: 'Works without a connection',
      ar: 'يعمل دون اتصال',
    },
    offlineItems: [
      {
        en: 'Reading saved lessons and writing notes.',
        ar: 'قراءة الدروس المحفوظة وتدوين الملاحظات.',
      },
      {
        en: 'Taking saved quizzes and submitting assignments, which wait to be sent.',
        ar: 'حلّ الاختبارات القصيرة المحفوظة وتسليم التكليفات التي تنتظر الإرسال.',
      },
      {
        en: 'Creating courses and lessons, and grading downloaded work.',
        ar: 'تأليف المقررات والدروس وتقييم التسليمات المنزّلة مسبقاً.',
      },
      {
        en: 'Signing in again on a browser where the person has signed in before.',
        ar: 'تسجيل الدخول مجدداً في متصفح سبق للشخص تسجيل الدخول فيه.',
      },
    ],
    onlineTitle: {
      en: 'Requires a connection',
      ar: 'يتطلب اتصالاً',
    },
    onlineItems: [
      {
        en: 'The first sign-in on each browser, and changing a temporary password.',
        ar: 'تسجيل الدخول لأول مرة في كل متصفح، وتغيير كلمة المرور المؤقتة.',
      },
      {
        en: 'Getting new courses, submissions and grades from the server.',
        ar: 'جلب المقررات والتسليمات والدرجات الجديدة من الخادم.',
      },
      {
        en: 'Loading server recordings or streaming YouTube videos.',
        ar: 'تحميل التسجيلات من الخادم أو مشاهدة فيديوهات يوتيوب عبر الإنترنت.',
      },
      {
        en: 'Opening this console and managing accounts. This guide and Help stay readable offline while the console is open.',
        ar: 'فتح هذه اللوحة وإدارة الحسابات. يمكنك قراءة هذا الدليل والمساعدة دون اتصال ما دامت اللوحة مفتوحة.',
      },
    ],
  },
  behindTheScenesSection: {
    title: {
      en: 'How sync works',
      ar: 'كيف تعمل المزامنة؟',
    },
    items: [
      {
        id: 'saved-encrypted',
        title: {
          en: 'Saved on the device first',
          ar: 'الحفظ على الجهاز أولاً',
        },
        body: {
          en: 'Each account’s work is kept separately in the browser. Drafts stay on the device until the student submits them.',
          ar: 'يُحفظ عمل كل حساب على حدة في المتصفح. وتبقى المسودات على الجهاز إلى أن يسلّمها الطالب.',
        },
      },
      {
        id: 'queue-sending',
        title: {
          en: 'Waiting in the Sync Queue',
          ar: 'الانتظار في طابور المزامنة',
        },
        body: {
          en: 'Waiting work is sent automatically when the app is open, unlocked, online and signed in to the server. If it asks “Sign in to sync”, the person enters their password.',
          ar: 'يُرسل العمل المنتظر تلقائياً عندما يكون التطبيق مفتوحاً وغير مقفل ومتصلاً وبجلسة دخول سارية على الخادم. إذا ظهرت عبارة «سجّل الدخول للمزامنة»، فعلى الشخص إدخال كلمة مروره.',
        },
      },
      {
        id: 'receipts-retries',
        title: {
          en: 'Knowing it arrived',
          ar: 'التأكّد من الوصول',
        },
        body: {
          en: '“Queued for sync” means the answer is still on the device. “Submitted” means the server has it. If the connection fails, the app tries again by itself. If the server rejects something, it stays in the queue with the reason.',
          ar: 'تعني «في انتظار المزامنة» أن الإجابة ما زالت على الجهاز، وتعني «تم التسليم» أنها وصلت إلى الخادم. إذا انقطع الاتصال يعيد التطبيق المحاولة تلقائياً. وإذا رفض الخادم عنصراً، فإنه يبقى في الطابور مع بيان السبب.',
        },
      },
      {
        id: 'two-devices',
        title: {
          en: 'One answer on two devices',
          ar: 'إجابة واحدة على جهازين',
        },
        body: {
          en: 'If a student edits the same answer on two devices, the server may combine the texts. If it cannot, it keeps both versions until an administrator chooses one. Graded answers never change without that review.',
          ar: 'إذا عدّل الطالب الإجابة نفسها من جهازين، فقد يدمج الخادم النصين. وإذا تعذّر ذلك، يحتفظ بالنسختين إلى أن يختار المسؤول إحداهما. ولا تتغيّر الإجابات المقيّمة دون هذه المراجعة.',
        },
      },
    ],
  },
  accessSection: {
    withoutCohorts: {
      title: {
        en: 'Accounts and courses',
        ar: 'الحسابات والمقررات',
      },
      paragraphs: [
        {
          en: 'Creating an account lets a person sign in. When course restrictions are off, every active student can open every course.',
          ar: 'إنشاء الحساب يتيح للشخص تسجيل الدخول. وعند تعطيل قيود المقررات، يستطيع كل طالب نشط فتح جميع المقررات.',
        },
      ],
    },
    withCohorts: {
      title: {
        en: 'Accounts, courses, and cohorts',
        ar: 'الحسابات والمقررات والدفعات',
      },
      paragraphs: [
        {
          en: 'Creating an account lets a person sign in. A cohort is a group of students that you link to one or more courses. A student in two cohorts still appears once in each course’s register.',
          ar: 'إنشاء الحساب يتيح للشخص تسجيل الدخول. أما الدفعة فهي مجموعة طلاب تربطها بمقرر واحد أو أكثر. ويظهر الطالب المشترك في دفعتين مرة واحدة في سجل كل مقرر.',
        },
        {
          en: 'In Preparation mode, active students still see every course while you set up cohorts. Once restrictions are enforced, students see only the courses their active cohorts give them. Their earlier answers stay in “My work”.',
          ar: 'في وضع الإعداد، يظل كل طالب نشط يرى جميع المقررات بينما تجهّز الدفعات. وعند تطبيق القيود، لا يرى الطالب إلا المقررات التي تتيحها له دفعاته النشطة. وتبقى إجاباته السابقة في «أعمالي».',
        },
      ],
    },
  },
  safetySection: {
    title: {
      en: 'Keeping data safe',
      ar: 'حماية البيانات',
    },
    items: [
      {
        id: 'encryption',
        title: {
          en: 'What is encrypted on the device',
          ar: 'ما الذي يُشفَّر على الجهاز؟',
        },
        body: {
          en: 'Drafts, submitted answers, their files and waiting changes are locked with a key made from the person’s password. Saved lessons and the notes written in them are not encrypted, so take care with shared devices.',
          ar: 'تُقفل المسودات والإجابات المسلّمة وملفاتها والتغييرات المنتظرة بمفتاح مشتق من كلمة مرور صاحبها. أما الدروس المحفوظة والملاحظات المدوّنة فيها فليست مشفّرة، فانتبه عند استخدام أجهزة مشتركة.',
        },
      },
      {
        id: 'screen-lock',
        title: {
          en: 'Screen lock',
          ar: 'قفل الشاشة التلقائي',
        },
        body: {
          en: 'The app locks after 30 minutes without activity for teachers, and 60 for students and administrators. An optional four-digit PIN opens it on that device, but sending work may still need the password.',
          ar: 'يُقفل التطبيق بعد ٣٠ دقيقة دون نشاط للمعلّمين، و٦٠ دقيقة للطلاب والمسؤولين. يفتحه رمز رباعي اختياري على الجهاز نفسه، لكن إرسال العمل قد يتطلب كلمة المرور.',
        },
      },
      {
        id: 'password-reset',
        title: {
          en: 'Password resets and unsent work',
          ar: 'إعادة تعيين كلمة المرور والعمل غير المرسل',
        },
        body: {
          en: 'A reset does not delete unsent work. The person signs in with the new password. If the app asks, they enter the old one in “Recover saved work”, now or later. Without the old password, that work may stay locked.',
          ar: 'لا تحذف إعادة التعيين العمل غير المرسل. يسجّل الشخص الدخول بكلمة المرور الجديدة، وإذا طلب التطبيق ذلك، يُدخل القديمة في «استرجاع العمل المحفوظ» الآن أو لاحقاً. ومن دون كلمة المرور القديمة قد يبقى هذا العمل مقفلاً.',
        },
      },
      {
        id: 'browser-data',
        title: {
          en: 'Before clearing data',
          ar: 'قبل مسح البيانات',
        },
        body: {
          en: 'Signing out keeps saved work. Clearing browser or app data deletes it for good. Ask people to sync first and copy any drafts or notes they need.',
          ar: 'يُبقي تسجيل الخروج العمل المحفوظ. أما مسح بيانات المتصفح أو التطبيق فيحذفه نهائياً. اطلب من المستخدمين المزامنة أولاً ونسخ ما يحتاجون إليه من مسودات وملاحظات.',
        },
      },
      {
        id: 'server-backups',
        title: {
          en: 'Server backups',
          ar: 'النسخ الاحتياطي على الخادم',
        },
        body: {
          en: 'Backups copy the server’s database. They do not include uploaded recordings, or work that is still on someone’s device.',
          ar: 'تنسخ النسخ الاحتياطية قاعدة بيانات الخادم. ولا تشمل التسجيلات المرفوعة ولا العمل الذي ما زال على أجهزة المستخدمين.',
        },
      },
    ],
  },
  limitsSection: {
    title: {
      en: 'Good to know',
      ar: 'حدود مهمة ينبغي معرفتها',
    },
    items: [
      {
        en: 'This console has no screen yet for settling two-version answers or checking server health and backups. Your technical team does this on the server.',
        ar: 'لا توجد في هذه اللوحة حالياً شاشة لتسوية الإجابات ذات النسختين أو لمتابعة حالة الخادم والنسخ الاحتياطي. يتولى فريقك التقني ذلك على الخادم.',
      },
      {
        en: 'Unsent work can only be sent from the browser where it was saved. If you use a campus server, a receipt confirms delivery to that server, which then forwards work to the cloud.',
        ar: 'لا يمكن إرسال العمل المنتظر إلا من المتصفح الذي حُفظ فيه. وإذا كنتم تستخدمون خادم الحرم الجامعي، فإن الإيصال يؤكد الوصول إليه، ثم يرسل هذا الخادم العمل إلى السحابة.',
      },
      {
        en: 'Audio and PDF files that teachers add in the lesson editor stay on the teacher’s device. Students do not receive them yet.',
        ar: 'تبقى ملفات الصوت وPDF التي يضيفها المعلّم في محرّر الدروس على جهازه. ولا تصل إلى الطلاب حالياً.',
      },
      {
        en: 'Finished lessons and practice quiz results do not follow a student to a new device.',
        ar: 'لا تنتقل الدروس المكتملة ونتائج الاختبارات التدريبية مع الطالب إلى جهاز جديد.',
      },
      {
        en: 'Some student and teacher screens still show English labels in Arabic mode.',
        ar: 'ما تزال بعض شاشات الطلاب والمعلّمين تعرض نصوصاً بالإنجليزية عند اختيار اللغة العربية.',
      },
    ],
  },
  nextSection: {
    title: {
      en: 'Where to go next',
      ar: 'الخطوة التالية',
    },
    body: {
      en: 'For step-by-step admin instructions, open “Help”.',
      ar: 'للاطّلاع على خطوات المهام الإدارية، افتح «المساعدة».',
    },
    links: [
      { tabId: 'adminDashboard' },
      { tabId: 'userManagement' },
      { tabId: 'cohorts', cohortsOnly: true },
      { tabId: 'help' },
    ],
  },
};

export function getOverviewNavLabel(t: Dictionary, tabId: OverviewNavTabId): string {
  switch (tabId) {
    case 'adminDashboard':
      return t.admin.navDashboard;
    case 'userManagement':
      return t.admin.navUsers;
    case 'cohorts':
      return t.placement.tab;
    case 'help':
      return t.help.title;
  }
}

export function getPlatformContent(
  language: Language,
  cohortsEnabled: boolean,
): ResolvedPlatformOverview {
  const b = PLATFORM_OVERVIEW_BLUEPRINT;
  const accessBlock = cohortsEnabled ? b.accessSection.withCohorts : b.accessSection.withoutCohorts;

  return {
    subtitle: b.subtitle[language],
    intro: b.intro[language],
    rolesSection: {
      title: b.rolesSection.title[language],
      items: b.rolesSection.items.map(role => ({
        id: role.id,
        title: role.title[language],
        summary: role.summary[language],
        worksOffline: role.worksOffline,
      })),
    },
    flowSection: {
      title: b.flowSection.title[language],
      intro: b.flowSection.intro[language],
      steps: b.flowSection.steps.map((step, index) => ({
        id: step.id,
        number: index + 1,
        actor: step.actor[language],
        title: step.title[language],
        body: step.body[language],
      })),
    },
    connectivitySection: {
      title: b.connectivitySection.title[language],
      offlineTitle: b.connectivitySection.offlineTitle[language],
      offlineItems: b.connectivitySection.offlineItems.map(item => item[language]),
      onlineTitle: b.connectivitySection.onlineTitle[language],
      onlineItems: b.connectivitySection.onlineItems.map(item => item[language]),
    },
    behindTheScenesSection: {
      title: b.behindTheScenesSection.title[language],
      items: b.behindTheScenesSection.items.map(item => ({
        id: item.id,
        title: item.title[language],
        body: item.body[language],
      })),
    },
    accessSection: {
      title: accessBlock.title[language],
      paragraphs: accessBlock.paragraphs.map(p => p[language]),
    },
    safetySection: {
      title: b.safetySection.title[language],
      items: b.safetySection.items.map(item => ({
        id: item.id,
        title: item.title[language],
        body: item.body[language],
      })),
    },
    limitsSection: {
      title: b.limitsSection.title[language],
      items: b.limitsSection.items.map(item => item[language]),
    },
    nextSection: {
      title: b.nextSection.title[language],
      body: b.nextSection.body[language],
      links: b.nextSection.links
        .filter(link => !link.cohortsOnly || cohortsEnabled)
        .map(link => link.tabId),
    },
  };
}

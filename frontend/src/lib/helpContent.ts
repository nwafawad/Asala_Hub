import type { HelpRole } from '@/components/help/HelpView';
import type { Dictionary, Language } from '@/lib/dictionary';

export type BilingualText = {
  readonly en: string;
  readonly ar: string;
};

export type StudentTabId =
  | 'dashboard'
  | 'courses'
  | 'assignments'
  | 'myWork'
  | 'progress'
  | 'syncQueue'
  | 'settings';

export type EducatorTabId =
  | 'curriculum'
  | 'gradeBook'
  | 'roster'
  | 'analytics'
  | 'syncQueue'
  | 'settings';

export type AdminTabId =
  | 'adminDashboard'
  | 'userManagement'
  | 'cohorts';

export type RoleTabIdMap = {
  student: StudentTabId;
  educator: EducatorTabId;
  admin: AdminTabId;
};

export type AnyHelpTabId = StudentTabId | EducatorTabId | AdminTabId;

export const VALID_TABS_BY_ROLE: { readonly [R in HelpRole]: readonly RoleTabIdMap[R][] } = {
  student: ['dashboard', 'courses', 'assignments', 'myWork', 'progress', 'syncQueue', 'settings'],
  educator: ['curriculum', 'gradeBook', 'roster', 'analytics', 'syncQueue', 'settings'],
  admin: ['adminDashboard', 'userManagement', 'cohorts'],
};

export type HelpIconName =
  | 'wifi'
  | 'wifiOff'
  | 'bookOpen'
  | 'fileText'
  | 'archive'
  | 'activity'
  | 'refresh'
  | 'shield'
  | 'settings'
  | 'bookPlus'
  | 'award'
  | 'users'
  | 'barChart'
  | 'dashboard'
  | 'userCog'
  | 'graduationCap'
  | 'helpCircle'
  | 'bookMarked'
  | 'checkCircle';

export interface HelpStep {
  readonly id: string;
  readonly title: BilingualText;
  readonly body: BilingualText;
  readonly cohortsOnly?: boolean;
}

export interface ChecklistItem {
  readonly id: string;
  readonly text: BilingualText;
}

export interface HelpTopic<TTab extends AnyHelpTabId = AnyHelpTabId> {
  readonly id: string;
  readonly title: BilingualText;
  readonly summary: BilingualText;
  readonly paragraphs: readonly BilingualText[];
  readonly bullets?: readonly BilingualText[];
  readonly note?: BilingualText;
  readonly tabId?: TTab;
  readonly cohortsOnly?: boolean;
  readonly keywords?: BilingualText;
}

export interface HelpSection<TTab extends AnyHelpTabId = AnyHelpTabId> {
  readonly id: string;
  readonly title: BilingualText;
  readonly icon: HelpIconName;
  readonly cohortsOnly?: boolean;
  readonly topics: readonly HelpTopic<TTab>[];
}

export interface TroubleshootingItem<TTab extends AnyHelpTabId = AnyHelpTabId> {
  readonly id: string;
  readonly question: BilingualText;
  readonly answer: readonly BilingualText[];
  readonly tabId?: TTab;
  readonly cohortsOnly?: boolean;
}

export interface GlossaryEntry {
  readonly id: string;
  readonly term: BilingualText;
  readonly definition: BilingualText;
  readonly cohortsOnly?: boolean;
}

export interface RoleHelpBlueprint<R extends HelpRole> {
  readonly role: R;
  readonly subtitle: BilingualText;
  readonly steps: readonly HelpStep[];
  readonly offlineChecklist?: readonly ChecklistItem[];
  readonly sections: readonly HelpSection<RoleTabIdMap[R]>[];
  readonly troubleshooting: readonly TroubleshootingItem<RoleTabIdMap[R]>[];
  readonly glossary: readonly GlossaryEntry[];
}

export interface ResolvedHelpStep {
  readonly id: string;
  readonly title: string;
  readonly body: string;
}

export interface ResolvedChecklistItem {
  readonly id: string;
  readonly text: string;
}

export interface ResolvedHelpTopic {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly paragraphs: readonly string[];
  readonly bullets: readonly string[];
  readonly note?: string;
  readonly tabId?: AnyHelpTabId;
  readonly searchText: string;
}

export interface ResolvedHelpSection {
  readonly id: string;
  readonly title: string;
  readonly icon: HelpIconName;
  readonly topics: readonly ResolvedHelpTopic[];
}

export interface ResolvedTroubleshootingItem {
  readonly id: string;
  readonly question: string;
  readonly answer: readonly string[];
  readonly tabId?: AnyHelpTabId;
  readonly searchText: string;
}

export interface ResolvedGlossaryEntry {
  readonly id: string;
  readonly term: string;
  readonly definition: string;
  readonly searchText: string;
}

export interface ResolvedRoleHelp {
  readonly role: HelpRole;
  readonly subtitle: string;
  readonly steps: readonly ResolvedHelpStep[];
  readonly offlineChecklist: readonly ResolvedChecklistItem[];
  readonly sections: readonly ResolvedHelpSection[];
  readonly troubleshooting: readonly ResolvedTroubleshootingItem[];
  readonly glossary: readonly ResolvedGlossaryEntry[];
}

/**
 * Normalizes English and Arabic text for forgiving search:
 * - NFKC + lowercase
 * - Removes Arabic diacritics (tashkeel), tatweel, and invisible directional marks
 * - Maps Alef variants (أ إ آ ٱ) to ا
 * - Maps Alef Maksura / Farsi Yeh (ى ی) to ي
 * - Maps Ta Marbuta (ة) to ه
 */
export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u0610-\u061A\u0640\u064B-\u065F\u0670\u06D6-\u06ED\u200B-\u200F\uFEFF]/g, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    .replace(/[\u0649\u06CC]/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchesSearchQuery(normalizedHaystack: string, rawQuery: string): boolean {
  const normalizedQuery = normalizeSearchText(rawQuery);
  if (!normalizedQuery) return true;
  const tokens = normalizedQuery.split(' ').filter(Boolean);
  return tokens.every(token => normalizedHaystack.includes(token));
}

export function getTabLabel(t: Dictionary, tabId: AnyHelpTabId): string {
  switch (tabId) {
    case 'dashboard':
      return t.nav.dashboard;
    case 'courses':
      return t.nav.courses;
    case 'assignments':
      return t.nav.assignments;
    case 'myWork':
      return t.myWork.title;
    case 'progress':
      return t.nav.progress;
    case 'syncQueue':
      return t.nav.syncQueue;
    case 'settings':
      return t.nav.settings;
    case 'curriculum':
      return t.educator.nav.curriculumBuilder;
    case 'gradeBook':
      return t.educator.nav.gradeBook;
    case 'roster':
      return t.educator.nav.cohortRoster;
    case 'analytics':
      return t.educator.nav.performanceAnalytics;
    case 'adminDashboard':
      return t.admin.navDashboard;
    case 'userManagement':
      return t.admin.navUsers;
    case 'cohorts':
      return t.placement.tab;
  }
}

const STUDENT_HELP: RoleHelpBlueprint<'student'> = {
  role: 'student',
  subtitle: {
    en: 'A plain guide to studying, writing assignments, and syncing on any connection.',
    ar: 'دليل مبسّط للدراسة وحلّ التكليفات ومزامنة أعمالك مهما كانت حالة اتصالك.',
  },
  offlineChecklist: [
    {
      id: 'checklist-signin',
      text: {
        en: 'Sign in while connected. If prompted to Create your password, set your personal password first.',
        ar: 'سجّل الدخول أثناء الاتصال. إذا طُلب منك إنشاء كلمة مرورك، فاختر كلمة مرور شخصية أولاً.',
      },
    },
    {
      id: 'checklist-refresh',
      text: {
        en: 'Open Courses & Modules and select Refresh courses so your latest course list is saved.',
        ar: 'افتح «المقررات ووحدات التعلم» واضغط «تحديث المقررات» لحفظ أحدث قائمة مقررات.',
      },
    },
    {
      id: 'checklist-download',
      text: {
        en: 'Refreshing also saves the lesson text. Check that each lesson you need shows Ready Offline. If one does not, select Download Module.',
        ar: 'يحفظ التحديث نصوص الدروس أيضًا. تأكّد من ظهور عبارة «جاهز للتصفح» على كل درس تحتاجه، وإن لم تظهر فاضغط «تحميل الوحدة».',
      },
    },
    {
      id: 'checklist-audio',
      text: {
        en: 'For audio lessons that allow caching, open the lesson and select Save audio offline. Hosted recordings and YouTube videos need a connection.',
        ar: 'في الدروس الصوتية القابلة للحفظ، افتح الدرس واضغط «حفظ الصوت للاستماع دون اتصال». التسجيلات المستضافة وفيديوهات يوتيوب تحتاج إلى اتصال.',
      },
    },
    {
      id: 'checklist-keep-data',
      text: {
        en: 'Do not clear browser site data or uninstall the app while drafts or submissions are waiting to sync.',
        ar: 'لا تمسح بيانات المتصفح ولا تحذف التطبيق ما دامت لديك مسودات أو تسليمات بانتظار المزامنة.',
      },
    },
  ],
  steps: [
    {
      id: 'student-step-1',
      title: {
        en: '1. Get ready online',
        ar: '١. استعد أثناء الاتصال',
      },
      body: {
        en: 'Sign in with a connection, refresh your courses, and save the lessons you need on this device.',
        ar: 'سجّل الدخول عبر الإنترنت، وحدّث مقرراتك، واحفظ الدروس التي تحتاجها على هذا الجهاز.',
      },
    },
    {
      id: 'student-step-2',
      title: {
        en: '2. Study and write offline',
        ar: '٢. ادرس واكتب دون اتصال',
      },
      body: {
        en: 'Read saved lessons, write notes, take quizzes, draft assignments, and queue submissions without internet.',
        ar: 'اقرأ الدروس المحفوظة، ودوّن ملاحظاتك، وحلّ الاختبارات، واكتب تكليفاتك وأضفها إلى قائمة المزامنة دون إنترنت.',
      },
    },
    {
      id: 'student-step-3',
      title: {
        en: '3. Reconnect and sync',
        ar: '٣. أعد الاتصال وزامن',
      },
      body: {
        en: 'Open Asala Hub when online. Queued work sends automatically, or select Sign in to sync if asked.',
        ar: 'افتح منصة أصالة عند عودة الاتصال. تُرسل الأعمال المنتظرة تلقائياً، أو اضغط «سجّل الدخول للمزامنة» إذا طُلب ذلك.',
      },
    },
    {
      id: 'student-step-4',
      title: {
        en: '4. Check delivery',
        ar: '٤. تأكّد من الوصول',
      },
      body: {
        en: 'Wait until your assignment shows Submitted or Accepted in My work, then check for grades and feedback.',
        ar: 'انتظر حتى تظهر حالة «تم التسليم» أو «تم الاستلام» في «أعمالي»، ثم تابع الدرجات وملاحظات المعلّم.',
      },
    },
  ],
  sections: [
    {
      id: 'student-basics',
      title: {
        en: 'Getting started and courses',
        ar: 'البداية والمقررات الدراسية',
      },
      icon: 'bookOpen',
      topics: [
        {
          id: 'student-what-is-asala',
          title: {
            en: 'What Asala Hub is and your Dashboard',
            ar: 'ما هي منصة أصالة واللوحة الرئيسية',
          },
          summary: {
            en: 'An offline-first learning app that keeps your courses and work on this device.',
            ar: 'منصة تعليمية تعمل دون اتصال وتحفظ مقرراتك وأعمالك على هذا الجهاز.',
          },
          paragraphs: [
            {
              en: 'Asala Hub is built for connections that drop or stay slow. Once you sign in online and save your courses, you can study and complete work offline on the same device.',
              ar: 'صُممت منصة أصالة للعمل حتى عند ضعف الإنترنت أو انقطاعه. بعد تسجيل الدخول عبر الشبكة وحفظ مقرراتك، يمكنك الدراسة وإنجاز أعمالك دون اتصال على الجهاز نفسه.',
            },
            {
              en: 'Your Dashboard gives a quick view of your active courses, completion rate, submitted assignments, upcoming deadlines, and recent sync activity.',
              ar: 'تعرض «اللوحة الرئيسية» ملخصاً سريعاً لمقرراتك النشطة، ونسبة الإنجاز، والتكليفات المسلّمة، والمواعيد القادمة، وآخر أنشطة المزامنة.',
            },
          ],
          tabId: 'dashboard',
        },
        {
          id: 'student-courses-lessons',
          title: {
            en: 'Browsing courses and saving lessons for offline study',
            ar: 'تصفح المقررات وحفظ الدروس للدراسة دون اتصال',
          },
          summary: {
            en: 'Find courses, filter by download status, and open all lesson types.',
            ar: 'ابحث في مقرراتك، وصفِّها حسب حالة التنزيل، وافتح جميع أنواع الدروس.',
          },
          paragraphs: [
            {
              en: 'Open Courses & Modules to see My courses. You can search by course, educator, or cohort, filter by All courses, Downloaded, In progress, or Completed, and sort by code, title, progress, or size.',
              ar: 'افتح «المقررات ووحدات التعلم» لعرض «مقرراتي». يمكنك البحث باسم المقرر أو المعلم أو الدفعة، والتصفية حسب «كل المقررات» أو «تم التنزيل» أو «قيد الدراسة» أو «مكتملة»، والترتيب حسب الرمز أو العنوان أو الإنجاز أو الحجم.',
            },
            {
              en: 'Use Refresh courses while online to update your course list and save the lesson text on this device. If a lesson does not show Ready Offline, select Download Module. Evict Cache only closes lessons until you download them again. It does not free up space yet, and it never deletes submitted assignments.',
              ar: 'اضغط «تحديث المقررات» أثناء الاتصال لتحديث قائمتك وحفظ نصوص الدروس على هذا الجهاز. إذا لم تظهر عبارة «جاهز للتصفح» على أحد الدروس، فاضغط «تحميل الوحدة». أما زر «تفريغ الذاكرة» فيغلق الدروس إلى أن تحمّلها من جديد، ولا يوفّر مساحة حاليًا، ولا يحذف التكليفات المسلّمة أبدًا.',
            },
          ],
          bullets: [
            {
              en: 'Reading Resource & Course Syllabus: read offline, resize text (A-, A, A+), switch to fullscreen, or switch between EN and العربية when both exist.',
              ar: 'مورد قراءة وخطة المقرر: تُقرأ دون اتصال مع إمكانية تغيير حجم الخط، ووضع ملء الشاشة، والتبديل بين العربية والإنجليزية عند توفر الترجمة.',
            },
            {
              en: 'Video Lesson: YouTube videos and hosted recordings need a connection (select Load recording for hosted files). Offline, open the Offline transcript & summary tab if your educator added one.',
              ar: 'درس مرئي: تحتاج فيديوهات يوتيوب والتسجيلات المستضافة إلى اتصال (اختر «تحميل التسجيل» للتسجيلات المستضافة). دون اتصال، انتقل إلى تبويب «النص والملخص دون اتصال» إن أضافه المعلّم.',
            },
            {
              en: 'Video Lecture (Audio): play with speed controls (0.75x to 2x). Select Save audio offline when available; hosted server recordings still need a connection.',
              ar: 'محاضرة مرئية (صوت): مشغل صوتي يدعم تغيير سرعة التشغيل من 0.75x إلى 2x. اضغط «حفظ الصوت للاستماع دون اتصال» عند توفره؛ أما التسجيلات المستضافة على الخادم فتتطلب اتصالاً.',
            },
            {
              en: 'PDF Document: read the text your educator wrote in the lesson. The PDF file itself is not sent to student devices yet, so ask your educator for a copy if you need it.',
              ar: 'مستند PDF: اقرأ النص الذي كتبه المعلّم في الدرس. لا يصل ملف PDF نفسه إلى أجهزة الطلاب حاليًا، فاطلب نسخة منه من معلّمك إذا احتجت إليها.',
            },
            {
              en: 'Quiz: answer questions offline and select Submit quiz answers to see your score and pass status right away, or use Retry quiz. Quiz attempts are stored locally and logged when you sync.',
              ar: 'اختبار قصير: أجب عن الأسئلة دون اتصال واضغط «إرسال إجابات الاختبار» لمعرفة نتيجتك فوراً، ويمكنك استخدام «إعادة الاختبار». تُحفظ محاولات الاختبار محلياً وتُسجَّل عند المزامنة.',
            },
            {
              en: 'Personal study notes & completion: type notes inside any lesson (saved privately on this device, even if a course later ends) and select Mark as completed to track your progress.',
              ar: 'الملاحظات الشخصية وإنجاز الدرس: دوّن ملاحظاتك داخل أي وحدة (تُحفظ بشكل خاص على جهازك حتى لو انتهى المقرر لاحقاً) واضغط «تحديد كمكتملة» لمتابعة تقدمك.',
            },
          ],
          tabId: 'courses',
        },
      ],
    },
    {
      id: 'student-assignments-work',
      title: {
        en: 'Assignments, drafts, and My work',
        ar: 'التكليفات والمسودات وأعمالي',
      },
      icon: 'fileText',
      topics: [
        {
          id: 'student-assignments-editor',
          title: {
            en: 'Writing assignments, attaching files, and submitting',
            ar: 'كتابة التكليفات وإرفاق الملفات والتسليم',
          },
          summary: {
            en: 'Auto-saved drafts, Markdown formatting, file attachments, and offline submission.',
            ar: 'حفظ تلقائي للمسودات، وتنسيق النص، وإرفاق الملفات، والتسليم دون اتصال.',
          },
          paragraphs: [
            {
              en: 'Open Assignments & Workspace to filter by All assignments, In progress and drafts, or Submitted and graded. Select any assignment to read the educator instructions, points, and due date.',
              ar: 'افتح «التكليفات ومساحة العمل» لتصفية التكليفات حسب «كل الواجبات» أو «قيد الإنجاز والمسودات» أو «المسلّمة والمصحّحة». اختر أي تكليف لقراءة تعليمات المعلّم والدرجات وتاريخ التسليم.',
            },
            {
              en: 'Type your answer in Write Solution (with formatting tools for bold, italic, headings, lists, and code) and check it in Markdown Preview. Your draft auto-saves encrypted on this device every 1.5 seconds.',
              ar: 'اكتب إجابتك في «كتابة الإجابة» (باستخدام أدوات التنسيق: عريض، مائل، عنوان، قائمة نقطية، كتلة كود) وراجعها في «معاينة التنسيق». تُحفظ مسودتك تلقائياً وبشكل مشفّر على هذا الجهاز كل ثانية ونصف.',
            },
          ],
          bullets: [
            {
              en: 'Attachments: drag and drop or choose files under Attach Solution Files / Diagrams. You can attach up to 20 files totalling 10 MiB or less.',
              ar: 'المرفقات: اسحب الملفات أو اخترها من «إرفاق ملفات الإجابة / المخططات». يمكنك إرفاق حتى ٢٠ ملفاً بحجم إجمالي لا يتجاوز ١٠ ميبي بايت.',
            },
            {
              en: 'Submitting: you must enter text or attach at least one file before selecting Submit Assignment Offline. Wait for files to finish loading before submitting.',
              ar: 'التسليم: يجب كتابة إجابة أو إرفاق ملف واحد على الأقل قبل الضغط على «تسليم التكليف بدون إنترنت». انتظر اكتمال قراءة الملفات قبل التسليم.',
            },
            {
              en: 'Draft Save History: Asala Hub saves up to 10 local snapshots as you write. Expand Draft Save History and select Restore Version to return to an earlier draft.',
              ar: 'سجل مسودات الحفظ: تحفظ المنصة حتى ١٠ نسخ محلية أثناء الكتابة. افتح «سجل مسودات الحفظ» واضغط «استعادة النسخة» للعودة إلى مسودة سابقة.',
            },
          ],
          tabId: 'assignments',
        },
        {
          id: 'student-my-work-statuses',
          title: {
            en: 'My work and how to read every delivery status',
            ar: 'قسم «أعمالي» والفرق بين حالات التسليم والتقييم',
          },
          summary: {
            en: 'Tell drafts, queued uploads, delivered work, grades, and revisions apart.',
            ar: 'كيف تميّز بين المسودة المحلية، والعمل المنتظر، والمستلَم، والمقيَّم، وما يحتاج إلى مراجعة.',
          },
          paragraphs: [
            {
              en: 'My work is your personal read-only archive. It keeps your drafts, uploads, files, grades, feedback, receipt numbers, and Recovered lesson notes—even after a course ends. Use the Show filter to narrow the list.',
              ar: '«أعمالي» هو أرشيفك الشخصي للقراءة فقط. يحتفظ بمسوداتك، وتسليماتك، وملفاتك، والدرجات، وملاحظات المعلّم، وأرقام الإيصالات، و«ملاحظات الدروس المسترجعة» حتى بعد انتهاء المقرر. استخدم قائمة «عرض» لتصفية النتائج.',
            },
          ],
          bullets: [
            {
              en: 'Draft / Local drafts: saved on this device only. You have not submitted it yet.',
              ar: 'مسودة / مسودات محلية: محفوظة على هذا الجهاز فقط، ولم تُسلَّم بعد.',
            },
            {
              en: 'Queued for sync / Waiting to upload: submitted on this device and waiting for a connection and valid sign-in to reach the server.',
              ar: 'في انتظار المزامنة / بانتظار الرفع: تم تسليمها محلياً وتنتظر الاتصال بالإنترنت وتسجيل دخول صالح لتصل إلى الخادم.',
            },
            {
              en: 'Submitted / Accepted: the receiving server confirmed your work and issued a Receipt number. On a campus network, this confirms delivery to the campus server.',
              ar: 'تم التسليم / تم الاستلام: أكّد الخادم استلام عملك وأصدر «رقم الإيصال». على شبكة الحرم الجامعي، يؤكد هذا وصول العمل إلى خادم الحرم.',
            },
            {
              en: 'Graded / Confirmed grade: your educator scored your work and the server confirmed it. Open the item to read Confirmed grade and Educator feedback. Graded work is locked.',
              ar: 'تم التقييم / الدرجة المؤكدة: قيّم المعلّم عملك وأكّد الخادم الدرجة. افتح العمل لقراءة «الدرجة المؤكدة» و«ملاحظات المعلّم». الأعمال المقيّمة تكون مقفلة.',
            },
            {
              en: 'Needs Revision: your educator left feedback asking for changes alongside a score. Because the score still locks the answer, replacing a graded answer requires administrator review.',
              ar: 'يحتاج مراجعة: ترك المعلّم ملاحظات مع درجة لطلب تعديل. ولأن الدرجة تُقفل الإجابة، يتطلب استبدال إجابة مقيّمة مراجعة المسؤول.',
            },
            {
              en: 'Delivery failed / Needs review: the server could not accept the upload. Open Sync Queue to see the reason and recovery steps.',
              ar: 'تعذر التسليم / بحاجة إلى مراجعة: تعذّر قبول الرفع من الخادم. افتح «طابور المزامنة» لمعرفة السبب وخيارات الاسترداد.',
            },
          ],
          tabId: 'myWork',
        },
        {
          id: 'student-progress-receipts',
          title: {
            en: 'Tracking progress, GPA, and printing receipts',
            ar: 'متابعة التقدم والمعدل التراكمي وطباعة الإيصالات',
          },
          summary: {
            en: 'Follow module completion, your 4.0 GPA, sync stages, and delivery proof.',
            ar: 'تابع إنجاز الوحدات، والمعدل التراكمي من 4.0، ومراحل المزامنة، وإيصالات التسليم.',
          },
          paragraphs: [
            {
              en: 'Open Progress & Sync Tracker to see your Course Completion Rate across current courses and your Overall Academic GPA calculated on a 4.0 scale from graded assignments.',
              ar: 'افتح «متابع التقدم والمزامنة» لمتابعة «نسبة إنجاز المقررات» الحالية و«المعدل التراكمي الأكاديمي» المحسوب على مقياس 4.0 من التكليفات المقيّمة.',
            },
            {
              en: 'Select any submission to view its 5-step Submission Sync Lifecycle Timeline. Once a submission is confirmed by the server with a sequence number, select Print submission receipt to print or save proof of delivery.',
              ar: 'اختر أي تسليم لعرض خطواته الخمس في «الجدول الزمني لمراحل مزامنة التسليم». وعندما يؤكد الخادم الاستلام برقم تسلسل، اضغط «طباعة إيصال التسليم» لطباعة إثبات الوصول أو حفظه.',
            },
          ],
          tabId: 'progress',
        },
      ],
    },
    {
      id: 'student-sync-account',
      title: {
        en: 'Sync queue, offline sign-in, and device settings',
        ar: 'طابور المزامنة والدخول دون اتصال وإعدادات الجهاز',
      },
      icon: 'refresh',
      topics: [
        {
          id: 'student-sync-queue',
          title: {
            en: 'Using the Sync Queue and fixing failed or conflicting items',
            ar: 'استخدام طابور المزامنة ومعالجة العناصر الفاشلة أو المتعارضة',
          },
          summary: {
            en: 'Check queued changes, retry failed uploads, and resolve two-version conflicts.',
            ar: 'راجع التغييرات المنتظرة، وأعد محاولة العناصر الفاشلة، وحلّ تعارض النسختين.',
          },
          paragraphs: [
            {
              en: 'The status pill in the top bar shows whether you are Synced, in Offline Mode, have Pending Sync items, or need to Sign in to sync. Open Sync Queue to see every change saved on this device.',
              ar: 'تعرض شارة الحالة أعلى الشاشة ما إذا كنت «متزامن» أو في «وضع غير متصل» أو لديك عناصر «في انتظار المزامنة» أو تحتاج إلى «سجّل الدخول للمزامنة». افتح «طابور المزامنة» لعرض كل تغيير محفوظ على جهازك.',
            },
          ],
          bullets: [
            {
              en: 'Manual sync & cleanup: select Sync Now while online to send waiting changes right away, or Clear Synced Logs to remove finished records.',
              ar: 'المزامنة اليدوية والتنظيف: اضغط «مزامنة الآن» أثناء الاتصال لإرسال التغييرات فوراً، أو «مسح السجلات المتزامنة» لإزالة السجلات المكتملة.',
            },
            {
              en: 'Failed items: read the reason shown on the item. For temporary network or server errors, select Retry now once connected.',
              ar: 'العناصر الفاشلة: اقرأ السبب الظاهر بجانب العنصر. للأخطاء المؤقتة في الشبكة أو الخادم، اضغط «إعادة المحاولة» بعد عودة الاتصال.',
            },
            {
              en: 'Course access ended before delivery: ask your administrator to restore access, sign in online, select Refresh courses, then open Sync Queue, choose Review saved work, check your answer and files, and select Add to sync queue.',
              ar: 'انتهت صلاحية الوصول قبل التسليم: اطلب من المسؤول استعادة الوصول، ثم سجّل الدخول متصلاً واختر «تحديث المقررات»، وبعدها افتح «طابور المزامنة» واضغط «مراجعة العمل المحفوظ» وتحقّق من إجابتك وملفاتك ثم اختر «إضافة إلى طابور المزامنة».',
            },
            {
              en: 'Two versions (conflict): if you edited the same assignment on another device, open it in Assignments & Workspace. Compare This device and Server version, choose Keep local text or Use server text, check attachments, and submit again. Then tell your administrator, who makes the final choice on the server.',
              ar: 'تعارض النسختين: إذا عدّلت التكليف نفسه من جهاز آخر، فافتحه في «التكليفات ومساحة العمل»، وقارن بين «هذا الجهاز» و«نسخة الخادم»، ثم اختر «احتفظ بالنص المحلي» أو «استخدم نص الخادم» وراجع المرفقات وأعد التسليم. ثم أبلغ المسؤول، فهو من يحسم الاختيار على الخادم.',
            },
          ],
          tabId: 'syncQueue',
        },
        {
          id: 'student-offline-signin-pin',
          title: {
            en: 'Offline sign-in, quick PIN, screen lock, and password recovery',
            ar: 'الدخول دون اتصال والرمز الرباعي وقفل الشاشة واسترجاع العمل',
          },
          summary: {
            en: 'How offline sign-in works, what the 4-digit PIN unlocks, and how to recover work after a reset.',
            ar: 'كيف يعمل الدخول دون اتصال، وماذا يفتح الرمز الرباعي، وكيف تسترجع عملك بعد إعادة تعيين كلمة المرور.',
          },
          paragraphs: [
            {
              en: 'Your first sign-in on a device always needs a connection. After that, you can sign in offline on the same device using your password.',
              ar: 'يتطلب أول تسجيل دخول على أي جهاز اتصالاً بالإنترنت. بعد ذلك يمكنك تسجيل الدخول دون اتصال على الجهاز نفسه باستخدام كلمة مرورك.',
            },
            {
              en: 'If you signed in offline without an active server session, select Sign in to sync at the top of the app when you reconnect and enter your password. Your screen and drafts stay open.',
              ar: 'إذا دخلت دون اتصال ولم تكن هناك جلسة خادم صالحة، فاضغط «سجّل الدخول للمزامنة» أعلى التطبيق عند عودة الاتصال وأدخل كلمة مرورك، دون أن تفقد الشاشة الحالية أو مسوداتك.',
            },
          ],
          bullets: [
            {
              en: 'Automatic lock & 4-digit PIN: student sessions lock after 1 hour of inactivity. You can set a 4-digit passcode in Settings to unlock faster on this device.',
              ar: 'القفل التلقائي والرمز الرباعي: تُقفل جلسة الطالب تلقائياً بعد ساعة من عدم النشاط. يمكنك إعداد رمز رباعي في «الإعدادات» لفتح الشاشة بسرعة على هذا الجهاز.',
            },
            {
              en: 'Important PIN limit: a PIN unlocks local work on this device only. If the app needs fresh server credentials to sync, enter your full account password.',
              ar: 'حد مهم للرمز الرباعي: يفتح الرمز الرباعي عملك المحلي على هذا الجهاز فقط. وإذا احتاج التطبيق لتجديد جلسة الخادم للمزامنة، فأدخل كلمة مرور حسابك الكاملة.',
            },
            {
              en: 'Password reset recovery: if your password was reset while unsent work was still on this device, enter your previous password in Recover saved work (or choose Continue and recover later and unlock it from the top banner later).',
              ar: 'الاسترجاع بعد إعادة تعيين كلمة المرور: إذا أُعيد تعيين كلمة مرورك بينما كان لديك عمل غير مرسل على الجهاز، فأدخل كلمة مرورك السابقة في «استرجاع العمل المحفوظ»، أو اختر «المتابعة والاسترجاع لاحقاً» وافتحه لاحقاً من الشريط العلوي.',
            },
          ],
          tabId: 'settings',
        },
        {
          id: 'student-signout-clear-theme',
          title: {
            en: 'Sign out vs. clearing local data, language, and theme',
            ar: 'تسجيل الخروج مقابل مسح البيانات المحلية واللغة والمظهر',
          },
          summary: {
            en: 'What stays safe when you sign out, what clearing storage destroys, and how to switch language or theme.',
            ar: 'ما الذي يبقى آمناً عند تسجيل الخروج، وما الذي يحذفه مسح البيانات، وكيف تغيّر اللغة والمظهر.',
          },
          paragraphs: [
            {
              en: 'Signing out from the profile menu at the top ends your session, but keeps your saved courses, drafts, notes, and queued work on this device. Drafts and queued work are encrypted. Saved lessons and the notes in them are not, so take care on a shared device.',
              ar: 'يُنهي «تسجيل الخروج» من قائمة الملف الشخصي أعلى الشاشة جلستك فقط، لكنه يحتفظ بمقرراتك المحفوظة ومسوداتك وملاحظاتك وأعمالك المنتظرة على هذا الجهاز. تكون المسودات والأعمال المنتظرة مشفّرة، أما الدروس المحفوظة والملاحظات المدوّنة فيها فليست مشفّرة، فانتبه عند استخدام جهاز مشترك.',
            },
          ],
          bullets: [
            {
              en: 'Exporting a backup: in Settings → Device Storage & Privacy, select Export My Data to download a JSON copy of your local notes, drafts, and logs.',
              ar: 'تصدير نسخة احتياطية: من «الإعدادات» ← قسم التخزين والخصوصية (Device Storage & Privacy)، اختر Export My Data لتنزيل نسخة من ملاحظاتك ومسوداتك وسجلاتك المحلية.',
            },
            {
              en: 'Clearing local data (destructive): Clear Local Data signs you out and permanently deletes offline modules, drafts, notes, and any unsent work in this browser. Sync first and check your drafts before clearing.',
              ar: 'مسح البيانات المحلية (إجراء نهائي): يؤدي خيار Clear Local Data إلى تسجيل خروجك وحذف الوحدات المحفوظة والمسودات والملاحظات وأي عمل غير متزامن نهائياً من هذا المتصفح. زامن أعمالك وتحقّق من مسوداتك قبل المسح.',
            },
            {
              en: 'Language & theme: use the language button (العربية / English) in the top bar to switch language and reading direction, and the sun/moon button (Toggle Theme) for light or dark mode.',
              ar: 'اللغة والمظهر: استخدم زر اللغة (English / العربية) أعلى الشاشة لتبديل اللغة واتجاه العرض، وزر «تغيير المظهر» للتبديل بين الوضع الفاتح والداكن.',
            },
          ],
          note: {
            en: 'A server backup cannot recover drafts or submissions that never finished syncing.',
            ar: 'لا يمكن للنسخ الاحتياطي على الخادم استعادة مسودة أو تسليم لم تكتمل مزامنته بعد.',
          },
          tabId: 'settings',
        },
      ],
    },
  ],
  troubleshooting: [
    {
      id: 'student-ts-queued',
      question: {
        en: 'Why does my assignment say Queued for sync instead of Submitted?',
        ar: 'لماذا يظهر التكليف بحالة «في انتظار المزامنة» بدلاً من «تم التسليم»؟',
      },
      answer: [
        {
          en: 'Queued for sync means your submission is safely saved on this device, not yet confirmed by the server. Connect to the internet, keep Asala Hub open and unlocked, and check the top status bar.',
          ar: 'تعني حالة «في انتظار المزامنة» أن إجابتك محفوظة بأمان على هذا الجهاز لكنها لم تصل إلى الخادم بعد. اتصل بالإنترنت وأبقِ منصة أصالة مفتوحة وغير مقفلة وتحقّق من شريط الحالة العلوي.',
        },
        {
          en: 'If you see Sign in to sync, enter your password so the upload can proceed. You can also open Sync Queue and select Sync Now.',
          ar: 'إذا ظهرت عبارة «سجّل الدخول للمزامنة»، فأدخل كلمة مرورك لإتمام الإرسال. كما يمكنك فتح «طابور المزامنة» والضغط على «مزامنة الآن».',
        },
      ],
      tabId: 'syncQueue',
    },
    {
      id: 'student-ts-signin-sync',
      question: {
        en: 'What should I do when I see Sign in to sync?',
        ar: 'ماذا أفعل عند ظهور عبارة «سجّل الدخول للمزامنة»؟',
      },
      answer: [
        {
          en: 'Select Sign in to sync in the top bar, verify the email shown, and enter your account password. Your open page and drafts stay untouched, and queued work begins sending.',
          ar: 'اضغط على «سجّل الدخول للمزامنة» في الشريط العلوي، وتأكّد من البريد الإلكتروني الظاهر، ثم أدخل كلمة مرور حسابك. ستبقى صفحتك الحالية ومسوداتك كما هي وسيبدأ إرسال الأعمال المنتظرة.',
        },
        {
          en: 'If the connection is poor right now, choose Keep working offline and try again later.',
          ar: 'إذا كان الاتصال ضعيفاً الآن، فاختر «متابعة العمل دون اتصال» وأعد المحاولة لاحقاً.',
        },
      ],
      tabId: 'syncQueue',
    },
    {
      id: 'student-ts-media-offline',
      question: {
        en: 'Why won’t a video or audio recording play offline?',
        ar: 'لماذا لا يعمل فيديو أو تسجيل صوتي دون اتصال؟',
      },
      answer: [
        {
          en: 'YouTube videos and hosted server recordings require an active connection. For video lessons, switch to the Offline transcript & summary tab to read any notes your educator provided.',
          ar: 'تحتاج فيديوهات يوتيوب والتسجيلات المستضافة على الخادم إلى اتصال نشط بالإنترنت. في الدروس المرئية، انتقل إلى تبويب «النص والملخص دون اتصال» لقراءة الملخص أو النص الذي أضافه المعلّم.',
        },
        {
          en: 'For other lessons that show Module Available Online Only, connect and select Download Module so they are ready next time.',
          ar: 'أما الدروس التي تعرض «الوحدة متاحة بالاتصال فقط»، فاتصل بالإنترنت واضغط «تحميل الوحدة» لتكون جاهزة لاحقاً.',
        },
      ],
      tabId: 'courses',
    },
    {
      id: 'student-ts-access-ended',
      question: {
        en: 'My upload failed because course access ended—did I lose my work?',
        ar: 'فشل رفع تكليفي بسبب انتهاء صلاحية الوصول إلى المقرر، هل ضاع عملي؟',
      },
      answer: [
        {
          en: 'No. Your saved answer and files remain on this device and can be viewed or downloaded in My work under Needs review.',
          ar: 'لا، إجابتك وملفاتك المحفوظة باقية على هذا الجهاز ويمكنك قراءتها أو تنزيل ملفاتها من «أعمالي» تحت تصنيف «بحاجة إلى مراجعة».',
        },
        {
          en: 'Ask your administrator to restore your course access. Once restored, connect, choose Refresh courses, open Sync Queue, select Review saved work on the failed item, and select Add to sync queue.',
          ar: 'اطلب من المسؤول استعادة وصولك إلى المقرر. بعد ذلك اتصل بالإنترنت واضغط «تحديث المقررات»، ثم افتح «طابور المزامنة» واختر «مراجعة العمل المحفوظ» على العنصر الفاشل واضغط «إضافة إلى طابور المزامنة».',
        },
      ],
      tabId: 'myWork',
    },
    {
      id: 'student-ts-conflict',
      question: {
        en: 'What if I see “This submission has two versions”?',
        ar: 'ماذا أفعل إذا ظهرت رسالة «لهذا التسليم نسختان»؟',
      },
      answer: [
        {
          en: 'This happens when the same assignment was edited on two devices. Open the assignment in Assignments & Workspace, compare This device and Server version, choose Keep local text or Use server text, review attachments, and submit again. Then tell your administrator. The server keeps both versions until they choose one.',
          ar: 'يحدث ذلك عند تعديل التكليف نفسه من جهازين مختلفين. افتح التكليف في «التكليفات ومساحة العمل»، وقارن بين «هذا الجهاز» و«نسخة الخادم»، واختر «احتفظ بالنص المحلي» أو «استخدم نص الخادم»، ثم راجع المرفقات وأعد التسليم. بعد ذلك أبلغ المسؤول، إذ يحتفظ الخادم بالنسختين إلى أن يختار إحداهما.',
        },
      ],
      tabId: 'assignments',
    },
    {
      id: 'student-ts-reset-recovery',
      question: {
        en: 'My password was reset while I had unsent work—how do I recover it?',
        ar: 'أُعيد تعيين كلمة مروري وكان لديّ عمل غير مرسل، كيف أسترجعه؟',
      },
      answer: [
        {
          en: 'Do not clear browser data. Sign in with your new password, then enter your previous password in Recover saved work. If you cannot recall it right away, choose Continue and recover later and unlock it from the top banner when ready.',
          ar: 'لا تمسح بيانات المتصفح. سجّل الدخول بكلمة مرورك الجديدة، ثم أدخل كلمة مرورك السابقة في «استرجاع العمل المحفوظ». وإن لم تتذكرها حالاً فاختر «المتابعة والاسترجاع لاحقاً» وافتح العمل لاحقاً من الشريط العلوي.',
        },
      ],
      tabId: 'settings',
    },
    {
      id: 'student-ts-storage-warning',
      question: {
        en: 'Why am I seeing a storage or full queue warning?',
        ar: 'لماذا يظهر تحذير انخفاض المساحة أو امتلاء قائمة المزامنة؟',
      },
      answer: [
        {
          en: 'The app warns when browser storage nears its 500 MB budget or when 150 items are waiting in the queue. Connect and select Sync now, then clear synced logs.',
          ar: 'ينبّهك التطبيق عندما تقترب مساحة التخزين من الحد المخصص (500 ميغابايت) أو عند وصول الطابور إلى 150 عنصراً منتظراً. اتصل بالشبكة واضغط «مزامنة الآن»، ثم امسح السجلات المتزامنة.',
        },
      ],
      tabId: 'syncQueue',
    },
  ],
  glossary: [
    {
      id: 'gloss-offline',
      term: { en: 'Offline', ar: 'دون اتصال' },
      definition: {
        en: 'Working without an internet or campus network connection using lessons and drafts saved on this device.',
        ar: 'العمل دون اتصال بالإنترنت أو شبكة الجامعة باستخدام الدروس والمسودات المحفوظة على هذا الجهاز.',
      },
    },
    {
      id: 'gloss-sync',
      term: { en: 'Sync', ar: 'المزامنة' },
      definition: {
        en: 'Sending your saved work to the server and downloading updated courses, grades, and feedback when connected.',
        ar: 'إرسال أعمالك المحفوظة إلى الخادم وتنزيل المقررات والدرجات والملاحظات المحدّثة عند الاتصال.',
      },
    },
    {
      id: 'gloss-queue',
      term: { en: 'Sync Queue', ar: 'طابور المزامنة' },
      definition: {
        en: 'The list of saved changes on this device waiting to be sent to the server.',
        ar: 'قائمة التغييرات المحفوظة على هذا الجهاز والتي تنتظر الإرسال إلى الخادم.',
      },
    },
    {
      id: 'gloss-draft',
      term: { en: 'Draft', ar: 'مسودة' },
      definition: {
        en: 'Work saved privately on this device that has not been submitted yet.',
        ar: 'عمل محفوظ بشكل خاص على هذا الجهاز ولم يُسلَّم بعد.',
      },
    },
    {
      id: 'gloss-queued',
      term: { en: 'Queued for sync', ar: 'في انتظار المزامنة' },
      definition: {
        en: 'Submitted work saved on this device and waiting for the server to confirm receipt.',
        ar: 'عمل مُسلَّم ومحفوظ على هذا الجهاز بانتظار تأكيد الاستلام من الخادم.',
      },
    },
    {
      id: 'gloss-submitted',
      term: { en: 'Submitted / Delivered', ar: 'تم التسليم / تم الاستلام' },
      definition: {
        en: 'The server received your submission and returned a receipt number.',
        ar: 'تأكيد استلام الخادم لتسليمك مع إصدار رقم إيصال.',
      },
    },
    {
      id: 'gloss-needs-revision',
      term: { en: 'Needs Revision', ar: 'يحتاج مراجعة' },
      definition: {
        en: 'Educator feedback noting changes needed on scored work. The score still locks the submission unless an administrator reviews it.',
        ar: 'حالة يحددها المعلّم لطلب تعديل على عمل مقيَّم. تبقى الإجابة مقفلة بالدرجة ما لم يراجعها المسؤول.',
      },
    },
    {
      id: 'gloss-pin',
      term: { en: '4-Digit Quick Passcode (PIN)', ar: 'الرمز الرباعي' },
      definition: {
        en: 'A short code set in Settings to unlock this device after inactivity. It unlocks local data only and does not replace your password for server sync.',
        ar: 'رمز قصير يُعدّ من «الإعدادات» لفتح الجهاز بعد فترة عدم النشاط. يفتح البيانات المحلية فقط ولا يغني عن كلمة المرور عند الحاجة للمزامنة مع الخادم.',
      },
    },
  ],
};

const EDUCATOR_HELP: RoleHelpBlueprint<'educator'> = {
  role: 'educator',
  subtitle: {
    en: 'A plain guide to building courses, grading offline, checking registers, and reviewing analytics.',
    ar: 'دليل مبسّط لبناء المقررات، والتقييم دون اتصال، ومراجعة سجل الطلاب وتحليلات الأداء.',
  },
  steps: [
    {
      id: 'educator-step-1',
      title: {
        en: '1. Refresh while online',
        ar: '١. حدّث بياناتك أثناء الاتصال',
      },
      body: {
        en: 'Sign in online so your courses, student registers, and student submissions download to this device.',
        ar: 'سجّل الدخول عبر الإنترنت لتنزيل مقرراتك وسجلات الطلاب والتسليمات على هذا الجهاز.',
      },
    },
    {
      id: 'educator-step-2',
      title: {
        en: '2. Author and grade offline',
        ar: '٢. ألّف الدروس وقيّم دون اتصال',
      },
      body: {
        en: 'Create courses, modules, quizzes, and assignments, or grade saved student work even when the signal drops.',
        ar: 'أنشئ المقررات والوحدات والاختبارات والتكليفات، وصحّح تسليمات الطلاب المحفوظة حتى عند انقطاع الاتصال.',
      },
    },
    {
      id: 'educator-step-3',
      title: {
        en: '3. Reconnect and sync',
        ar: '٣. أعد الاتصال وزامن',
      },
      body: {
        en: 'Open Asala Hub online to publish queued lessons and send grades. Select Sign in to sync if prompted.',
        ar: 'افتح منصة أصالة عند عودة الاتصال لنشر الدروس وإرسال الدرجات. اضغط «سجّل الدخول للمزامنة» إذا طُلب ذلك.',
      },
    },
    {
      id: 'educator-step-4',
      title: {
        en: '4. Confirm grades and reports',
        ar: '٤. تحقّق من الاعتماد والتقارير',
      },
      body: {
        en: 'Check Grade Book & Grader and Performance Analytics after syncing to verify confirmed grades and missing work.',
        ar: 'راجع «سجل الدرجات والتقييم» و«تحليلات الأداء الأكاديمي» بعد المزامنة للتأكد من اعتماد الدرجات وحالة الأعمال الناقصة.',
      },
    },
  ],
  sections: [
    {
      id: 'educator-authoring',
      title: {
        en: 'Courses, lessons, quizzes, and publishing',
        ar: 'المقررات والدروس والاختبارات والنشر',
      },
      icon: 'bookPlus',
      topics: [
        {
          id: 'educator-create-courses-modules',
          title: {
            en: 'Creating courses, modules, assignments, and quizzes',
            ar: 'إنشاء المقررات والوحدات والتكليفات والاختبارات',
          },
          summary: {
            en: 'Use Curriculum Builder, Module Studio, and Assignment Studio in English and Arabic.',
            ar: 'استخدم «منشئ المناهج والدروس» لإعداد المحتوى التعليمي والتكليفات بالعربية والإنجليزية.',
          },
          paragraphs: [
            {
              en: 'In Curriculum Builder, select New Course to create a course with a code, English title, and optional Arabic title. Select any course to view and edit its Curriculum Sequence.',
              ar: 'في «منشئ المناهج والدروس»، اضغط «مقرر جديد» لإضافة مقرر برمز وعنوان إنجليزي وعنوان عربي اختياري. اختر أي مقرر لعرض وتعديل «تسلسل المنهج».',
            },
          ],
          bullets: [
            {
              en: 'Add Learning Module: opens Module Studio with Editor, Live Preview, and English / العربية tabs. Supports Reading (Markdown), Audio Lecture (record voice notes directly or upload MP3/WAV), Video Lesson (YouTube link plus offline fallback transcript), Interactive Quiz, Assignment, and PDF Document.',
              ar: 'إضافة وحدة دراسية: تفتح محرر الوحدات مع معاينة مباشرة وتبديل بين الإنجليزية والعربية. تدعم: القراءة، والمحاضرة الصوتية (تسجيل صوتي مباشر أو رفع ملف)، والدرس المرئي (رابط يوتيوب مع نص بديل للعمل دون اتصال)، والاختبار التفاعلي، والتكليف، ومستند PDF.',
            },
            {
              en: 'Audio and PDF files stay on your device: recordings and PDF files you add in Module Studio are not sent to students yet. Write the main points in the lesson text, or use a YouTube link for a video, so every student can follow.',
              ar: 'ملفات الصوت وPDF تبقى على جهازك: لا تصل إلى الطلاب حاليًا التسجيلات وملفات PDF التي تضيفها في محرر الوحدات. اكتب النقاط الأساسية في نص الدرس، أو استخدم رابط يوتيوب للفيديو، حتى يتمكن كل طالب من المتابعة.',
            },
            {
              en: 'Add Assignment: opens Assignment Studio for graded tasks—Online Text Submission, File Upload (PDF/Doc/Zip), or Graded Quiz Assessment—with due date, max points, bilingual instructions, and Student Preview.',
              ar: 'إضافة تكليف: تفتح محرر التكليفات المقيّمة (إجابة نصية، رفع ملفات، أو اختبار مقيّم) مع تحديد تاريخ التسليم والدرجة القصوى والتعليمات باللغتين ومعاينة الطالب.',
            },
            {
              en: 'Title limit & translations: titles can be up to 200 characters. Clearing an Arabic translation in the studio removes it cleanly on the next sync.',
              ar: 'حد العنوان والترجمة: الحد الأقصى للعنوان ٢٠٠ حرف. وعند مسح الترجمة العربية وحفظ التعديل، تُحذف بوضوح في المزامنة التالية.',
            },
          ],
          tabId: 'curriculum',
        },
        {
          id: 'educator-publishing-offline',
          title: {
            en: 'Publishing and what works offline',
            ar: 'النشر وما يعمل دون اتصال',
          },
          summary: {
            en: 'Understand what saves offline, when students see changes, and course ownership rules.',
            ar: 'ما يمكنك إنجازه دون اتصال، ومتى يرى الطلاب التعديلات، وقواعد ملكية المقررات.',
          },
          paragraphs: [
            {
              en: 'Saving a course, module, quiz, or assignment stores it on this device immediately and adds it to your Sync Queue. Students see published changes after your device syncs with the server.',
              ar: 'عند حفظ مقرر أو وحدة أو اختبار أو تكليف، يُحفظ فوراً على جهازك ويُضاف إلى «طابور المزامنة». يظهر المحتوى المنشور للطلاب بعد مزامنة جهازك مع الخادم.',
            },
          ],
          bullets: [
            {
              en: 'Works offline: creating courses, authoring and editing modules/assignments/quizzes, recording voice notes, grading already-downloaded submissions, and viewing saved registers and reports.',
              ar: 'يعمل دون اتصال: إنشاء المقررات، وتأليف وتعديل الوحدات والتكليفات والاختبارات، وتسجيل الملاحظات الصوتية، وتقييم التسليمات المنزّلة مسبقاً، ومطالعة السجلات والتقارير المحفوظة.',
            },
            {
              en: 'Needs a connection: syncing courses and grades to the server, downloading new student submissions, refreshing the Student Register, and confirming missing-work lists in Performance Analytics.',
              ar: 'يحتاج إلى اتصال: مزامنة المقررات والدرجات مع الخادم، وتنزيل تسليمات الطلاب الجديدة، وتحديث «سجل الطلاب»، وتأكيد قوائم الأعمال الناقصة في «تحليلات الأداء الأكاديمي».',
            },
            {
              en: 'Course ownership: in enforced cohort mode, Curriculum Builder shows courses confirmed as yours plus courses you created on this device. If a course becomes unavailable while an editor is open, the editor stays open so you can copy your text or save again later.',
              ar: 'ملكية المقررات: عند تفعيل قيود الدفعات، يعرض «منشئ المناهج والدروس» المقررات المؤكدة باسمك إضافة إلى المقررات التي أنشأتها محلياً. وإذا أصبح مقرر غير متاح أثناء فتح المحرر، يبقى المحرر مفتوحاً لنسخ نصك أو حفظه لاحقاً.',
            },
          ],
          note: {
            en: 'New courses created offline appear in an administrator’s cohort course list only after they sync to the server.',
            ar: 'تظهر المقررات الجديدة المنشأة دون اتصال في قائمة ربط المقررات لدى المسؤول فقط بعد مزامنتها مع الخادم.',
          },
          tabId: 'curriculum',
        },
      ],
    },
    {
      id: 'educator-grading-students',
      title: {
        en: 'Grading, student register, and analytics',
        ar: 'التقييم وسجل الطلاب وتحليلات الأداء',
      },
      icon: 'award',
      topics: [
        {
          id: 'educator-gradebook',
          title: {
            en: 'Grade Book, scoring, feedback, and Needs Revision',
            ar: 'سجل الدرجات والتقييم والملاحظات وحالة «يحتاج مراجعة»',
          },
          summary: {
            en: 'Inspect answers and files, record scores offline, and read confirmation statuses.',
            ar: 'معاينة الإجابات والمرفقات، ورصد الدرجات دون اتصال، وفهم حالات اعتماد الدرجة.',
          },
          paragraphs: [
            {
              en: 'Open Grade Book & Grader to review student work. Switch between Current roster and All grading history (which includes former students and older assignments). Filter by course, cohort, assignment, student name, or status.',
              ar: 'افتح «سجل الدرجات والتقييم» لمراجعة تسليمات الطلاب. يمكنك التبديل بين «السجل الحالي» و«سجل التقييم الكامل» (الذي يشمل الطلاب السابقين والتكليفات القديمة)، والتصفية حسب المقرر أو الدفعة أو التكليف أو الاسم أو الحالة.',
            },
          ],
          bullets: [
            {
              en: 'Inspect & Grade: read the student’s solution and download any attachments. Scores start blank for ungraded work so every score is deliberate. Zero (0) is a valid score up to the submission maximum.',
              ar: 'معاينة وتقييم: اقرأ إجابة الطالب ونزّل الملفات المرفقة. تبدأ خانة الدرجة فارغة للتسليمات غير المقيّمة لضمان الإدخال المتعمّد، ويُقبل الصفر (0) كدرجة صالحة حتى الدرجة القصوى.',
            },
            {
              en: 'Evaluation Outcome & feedback: write Educator Feedback, choose Passed / Satisfactory or Needs Revision, and select Save Grade to queue the grade for sync.',
              ar: 'نتيجة التقييم والملاحظات: اكتب «ملاحظات المعلم»، واختر «اجتاز / مرضي» أو «يحتاج مراجعة»، ثم اضغط «حفظ الدرجة» لإدراجها في طابور المزامنة.',
            },
            {
              en: 'Needs Revision rule: marks your feedback on scored work and shows in the student’s assignment list, but the recorded score still locks the answer. Replacing a graded answer requires administrator review.',
              ar: 'حالة «يحتاج مراجعة»: تسجّل ملاحظاتك على العمل المقيَّم وتظهر لدى الطالب، لكن الدرجة تظل تقفل الإجابة؛ واستبدالها يتطلب مراجعة المسؤول.',
            },
            {
              en: 'Grade statuses: Grade awaiting sync means saved locally; Graded means confirmed by the server; Grade rejected or Awaiting conflict resolution means the submission needs review before a grade can be confirmed. Confirmed counts and averages include confirmed grades only.',
              ar: 'حالات الدرجة: «الدرجة بانتظار المزامنة» تعني محفوظة محلياً؛ و«تم التقييم» تعني مؤكدة من الخادم؛ أما «رُفضت الدرجة» أو «بانتظار حل التعارض» فتتطلب مراجعة التسليم. لا تدخل الدرجات في الإحصاءات والمتوسطات إلا بعد تأكيدها.',
            },
          ],
          tabId: 'gradeBook',
        },
        {
          id: 'educator-roster',
          title: {
            en: 'Using the Student Register',
            ar: 'استخدام سجل الطلاب',
          },
          summary: {
            en: 'View enrolled students per course and save an offline copy of the register.',
            ar: 'اعرض الطلاب المسجّلين في كل مقرر واحفظ نسخة مشفّرة منه للرجوع إليها دون اتصال.',
          },
          paragraphs: [
            {
              en: 'Open Student Register to choose one of your courses, filter by cohort, and search by student name or email. Each active student appears once per course even if they belong to several cohorts.',
              ar: 'افتح «سجل الطلاب» لاختيار أحد مقرراتك، والتصفية حسب الدفعة، والبحث بالاسم أو البريد الإلكتروني. يظهر كل طالب نشط مرة واحدة لكل مقرر حتى إن كان في أكثر من دفعة.',
            },
            {
              en: 'Select Refresh roster while online to save a verified encrypted copy on this device. Check Roster last verified when viewing offline. The register is read-only—contact an administrator to change student enrollment.',
              ar: 'اضغط «تحديث السجل» أثناء الاتصال لحفظ نسخة مؤكدة ومشفّرة على جهازك، وراجع تاريخ «آخر تحقق من السجل» عند العمل دون اتصال. هذا السجل للقراءة فقط، وتواصل مع المسؤول لتعديل تسجيل الطلاب.',
            },
          ],
          note: {
            en: 'If cohort mode is turned off on this server, the register shows as unavailable; you can still grade received submissions using All grading history in Grade Book & Grader.',
            ar: 'إذا كانت إدارة الدفعات معطّلة على الخادم، فلن يكون السجل متاحاً؛ ومع ذلك يمكنك الاستمرار في تقييم التسليمات عبر «سجل التقييم الكامل» في «سجل الدرجات والتقييم».',
          },
          tabId: 'roster',
        },
        {
          id: 'educator-analytics',
          title: {
            en: 'Performance Analytics and missing-work reports',
            ar: 'تحليلات الأداء الأكاديمي وتقارير الأعمال الناقصة',
          },
          summary: {
            en: 'Read confirmed totals, averages, and when missing-work counts are verified.',
            ar: 'فهم الأعداد المؤكدة والمتوسطات، ومتى تكون قوائم الأعمال الناقصة موثّقة.',
          },
          paragraphs: [
            {
              en: 'Performance Analytics shows per-assignment figures for your selected course and cohort: Eligible students, Confirmed submissions, No confirmed submission, Confirmed grades, and Average of confirmed grades.',
              ar: 'تعرض «تحليلات الأداء الأكاديمي» إحصاءات كل تكليف في المقرر والدفعة المختارين: «الطلاب المؤهلون»، و«التسليمات المؤكدة»، و«بلا تسليم مؤكد»، و«الدرجات المؤكدة»، و«متوسط الدرجات المؤكدة».',
            },
            {
              en: 'Unconfirmed local grades are excluded from averages. Each student counts once per assignment.',
              ar: 'تُستبعد الدرجات المحلية غير المؤكدة من المتوسط، ويُحسب كل طالب مرة واحدة لكل تكليف.',
            },
          ],
          bullets: [
            {
              en: 'When “Not confirmed” appears: missing-work counts and the list of Students without a confirmed submission appear only after refreshing both the register and all submissions online (with student identities present). Offline or after a partial refresh, totals and confirmed grades remain visible while missing work shows Not confirmed so no student is wrongly flagged.',
              ar: 'متى تظهر عبارة «غير مؤكد»: لا يُحسب عدد الأعمال الناقصة ولا تظهر قائمة «طلاب لم يتأكد تسليمهم» إلا بعد تحديث السجل وجميع التسليمات عبر الشبكة مع توفر هوية الطلاب. دون اتصال أو عند تحديث جزئي، تبقى الإجماليات والدرجات المؤكدة ظاهرة بينما تظهر الأعمال الناقصة «غير مؤكد» لتجنّب اتهام أي طالب خطأً.',
            },
          ],
          tabId: 'analytics',
        },
      ],
    },
    {
      id: 'educator-sync-settings',
      title: {
        en: 'Sync queue and account settings',
        ar: 'طابور المزامنة وإعدادات الحساب',
      },
      icon: 'settings',
      topics: [
        {
          id: 'educator-sync-queue',
          title: {
            en: 'Managing your Sync Queue',
            ar: 'إدارة طابور المزامنة',
          },
          summary: {
            en: 'Check queued lessons and grades, retry failed items, and reconnect to sync.',
            ar: 'راقب الدروس والدرجات المنتظرة، وأعد محاولة العناصر الفاشلة، وسجّل الدخول للمزامنة عند الحاجة.',
          },
          paragraphs: [
            {
              en: 'Open Sync Queue to inspect every course, module, assignment, and grade waiting to sync. Use Sync Now while online to send due changes immediately, or Clear Synced Logs to tidy finished items.',
              ar: 'افتح «طابور المزامنة» لمتابعة كل مقرر أو وحدة أو تكليف أو درجة بانتظار المزامنة. اضغط «مزامنة الآن» أثناء الاتصال لإرسال التغييرات فوراً، أو «مسح السجلات المتزامنة» لإزالة السجلات المكتملة.',
            },
            {
              en: 'If a newly created module or assignment is rejected as invalid, open it in Curriculum Builder, complete the missing details, and save again—Asala Hub queues a fresh creation automatically.',
              ar: 'إذا رُفض إنشاء وحدة أو تكليف لوجود بيانات ناقصة أو غير صالحة، فافتح العنصر في «منشئ المناهج والدروس» واستكمل بياناته ثم احفظه مجدداً؛ وستُدرج المنصة محاولة إنشاء جديدة تلقائياً.',
            },
          ],
          tabId: 'syncQueue',
        },
        {
          id: 'educator-settings',
          title: {
            en: 'Settings, session lock, storage, language, and theme',
            ar: 'الإعدادات وقفل الجلسة والتخزين واللغة والمظهر',
          },
          summary: {
            en: 'Set a 4-digit PIN, export local records, and know what clearing local data removes.',
            ar: 'إعداد الرمز الرباعي، وتصدير نسخة محلية، ومعرفة أثر مسح البيانات المحلية.',
          },
          paragraphs: [
            {
              en: 'Educator sessions lock automatically after 30 minutes of inactivity. In Settings, you can set a 4-digit Quick Passcode to unlock this device faster. Remember: a PIN unlocks local work only; use your account password when the server requires sign-in to sync.',
              ar: 'تُقفل جلسة المعلّم تلقائياً بعد ٣٠ دقيقة من عدم النشاط. يمكنك من «الإعدادات» ضبط رمز رباعي لفتح الجهاز بسرعة. تذكّر أن الرمز الرباعي يفتح العمل المحلي فقط؛ وعند الحاجة لتجديد جلسة الخادم للمزامنة أدخل كلمة مرور حسابك.',
            },
            {
              en: 'Sign Out from the top profile menu keeps your local courses and queued grades on this device. Clear Local Data in Settings permanently deletes local courses, drafts, and unsent grades from this browser—always sync first and use Export My Data if you want a backup.',
              ar: 'يحتفظ «تسجيل الخروج» من قائمة الملف الشخصي بأعمالك المحلية والدرجات المنتظرة على هذا الجهاز. أما خيار Clear Local Data في «الإعدادات» فيحذف المقررات المحلية والمسودات والدرجات غير المرسلة نهائياً من المتصفح، لذا زامن أولاً ويمكنك تنزيل نسخة عبر Export My Data.',
            },
            {
              en: 'Use the top header buttons to switch between English and العربية and between light and dark themes.',
              ar: 'استخدم أزرار الشريط العلوي للتبديل بين العربية والإنجليزية وبين المظهر الفاتح والداكن.',
            },
          ],
          tabId: 'settings',
        },
      ],
    },
  ],
  troubleshooting: [
    {
      id: 'educator-ts-grade-pending',
      question: {
        en: 'Why isn’t a grade I saved showing in the confirmed count or average?',
        ar: 'لماذا لا تظهر الدرجة التي حفظتها ضمن الدرجات المؤكدة أو المتوسط؟',
      },
      answer: [
        {
          en: 'Locally saved grades remain provisional until the server accepts them. Check Sync Queue or the top status indicator to make sure you are connected and synced.',
          ar: 'تبقى الدرجات المحفوظة محلياً مؤقتة حتى يعتمدها الخادم. تحقّق من «طابور المزامنة» أو شارة الحالة العلوية للتأكد من اتصالك وإتمام المزامنة.',
        },
      ],
      tabId: 'gradeBook',
    },
    {
      id: 'educator-ts-not-confirmed',
      question: {
        en: 'Why does Performance Analytics show “Not confirmed” for missing work?',
        ar: 'لماذا تعرض «تحليلات الأداء الأكاديمي» عبارة «غير مؤكد» للأعمال الناقصة؟',
      },
      answer: [
        {
          en: 'The app hides missing-work counts whenever you are offline, a refresh failed, or some submissions lack student identity. Connect to the internet and select Refresh roster to confirm the latest register and submissions.',
          ar: 'يُخفي التطبيق أعداد الأعمال الناقصة عند عدم الاتصال أو فشل التحديث أو غياب هوية الطالب في بعض الإجابات. اتصل بالإنترنت واضغط «تحديث السجل» لتأكيد أحدث سجل وتسليمات.',
        },
      ],
      tabId: 'analytics',
    },
    {
      id: 'educator-ts-register-unavailable',
      question: {
        en: 'Why does Student Register say rosters are unavailable?',
        ar: 'لماذا يظهر في «سجل الطلاب» أن سجلات الدفعات غير متاحة؟',
      },
      answer: [
        {
          en: 'Student registers are enabled only when the server uses cohort preparation or enforcement mode. You can still grade all received work in Grade Book & Grader under All grading history.',
          ar: 'لا تتوفر سجلات الطلاب إلا عندما يفعّل الخادم وضع إعداد أو تطبيق الدفعات. يمكنك مع ذلك تقييم جميع التسليمات المستلمة من «سجل التقييم الكامل» داخل «سجل الدرجات والتقييم».',
        },
      ],
      tabId: 'gradeBook',
    },
    {
      id: 'educator-ts-stale-grade',
      question: {
        en: 'What if a student updated their submission before my grade synced?',
        ar: 'ماذا يحدث إذا حدّث الطالب تسليمه قبل مزامنة درجتي؟',
      },
      answer: [
        {
          en: 'Asala Hub protects against grading an outdated answer. Reopen the submission in Grade Book & Grader to review the latest version, then save your grade again.',
          ar: 'تمنع منصة أصالة رصد درجة على إجابة قديمة. أعد فتح التسليم في «سجل الدرجات والتقييم» لمراجعة أحدث نسخة، ثم احفظ الدرجة مجدداً.',
        },
      ],
      tabId: 'gradeBook',
    },
    {
      id: 'educator-ts-course-unavailable',
      question: {
        en: 'Why did saving a lesson say “Course unavailable”?',
        ar: 'لماذا ظهرت رسالة «المقرر غير متاح» عند حفظ درس؟',
      },
      answer: [
        {
          en: 'Your confirmed course ownership changed while the editor was open. Your text stays open on screen—copy it if needed, or reconnect and save again once your administrator confirms access.',
          ar: 'تغيّرت حالة تأكيد ملكية المقرر أثناء فتح المحرر. يبقى نصك مفتوحاً على الشاشة؛ يمكنك نسخه أو إعادة الاتصال والحفظ مجدداً بعد تأكيد صلاحيتك من المسؤول.',
        },
      ],
      tabId: 'curriculum',
    },
    {
      id: 'educator-ts-signin-sync',
      question: {
        en: 'What should I do if I see Sign in to sync or my screen locked?',
        ar: 'ماذا أفعل إذا ظهرت عبارة «سجّل الدخول للمزامنة» أو أُقفلت الشاشة؟',
      },
      answer: [
        {
          en: 'Enter your PIN or password to unlock the screen. If you see Sign in to sync while online, select it and enter your full account password to send queued lessons and grades without losing open work.',
          ar: 'أدخل الرمز الرباعي أو كلمة المرور لفتح الشاشة. وإذا ظهرت عبارة «سجّل الدخول للمزامنة» أثناء الاتصال، فاضغط عليها وأدخل كلمة مرور حسابك الكاملة لإرسال الدروس والدرجات المنتظرة دون فقدان عملك المفتوح.',
        },
      ],
      tabId: 'syncQueue',
    },
  ],
  glossary: [
    {
      id: 'gloss-ed-offline',
      term: { en: 'Offline', ar: 'دون اتصال' },
      definition: {
        en: 'Authoring lessons or grading downloaded submissions without an internet connection.',
        ar: 'إعداد الدروس أو تقييم التسليمات المنزّلة مسبقاً دون اتصال بالإنترنت.',
      },
    },
    {
      id: 'gloss-ed-sync',
      term: { en: 'Sync', ar: 'المزامنة' },
      definition: {
        en: 'Publishing queued courses, lessons, and grades to the server and pulling new student work when connected.',
        ar: 'نشر المقررات والدروس والدرجات المنتظرة إلى الخادم وجلب تسليمات الطلاب الجديدة عند الاتصال.',
      },
    },
    {
      id: 'gloss-ed-queue',
      term: { en: 'Sync Queue', ar: 'طابور المزامنة' },
      definition: {
        en: 'The local list of authored changes and grades waiting to be confirmed by the server.',
        ar: 'القائمة المحلية للتعديلات والدرجات التي تنتظر تأكيد الخادم.',
      },
    },
    {
      id: 'gloss-ed-confirmed-grade',
      term: { en: 'Confirmed grade', ar: 'الدرجة المؤكدة' },
      definition: {
        en: 'A score accepted by the server. Only confirmed grades are counted in averages and analytics.',
        ar: 'درجة اعتمدها الخادم. ولا تدخل في المتوسطات وتحليلات الأداء إلا الدرجات المؤكدة.',
      },
    },
    {
      id: 'gloss-ed-needs-revision',
      term: { en: 'Needs Revision', ar: 'يحتاج مراجعة' },
      definition: {
        en: 'An evaluation status letting the student know changes are requested while the recorded score remains locked.',
        ar: 'حالة تقييم تُبلّغ الطالب بطلب تعديلات مع بقاء الإجابة مقفلة بالدرجة المسجّلة.',
      },
    },
    {
      id: 'gloss-ed-roster',
      term: { en: 'Student Register', ar: 'سجل الطلاب' },
      definition: {
        en: 'The read-only list of active students enrolled in one of your courses through cohorts.',
        ar: 'قائمة للقراءة فقط بالطلاب النشطين المسجّلين في أحد مقرراتك عبر الدفعات.',
      },
    },
    {
      id: 'gloss-ed-pin',
      term: { en: '4-Digit Quick Passcode (PIN)', ar: 'الرمز الرباعي' },
      definition: {
        en: 'Unlocks this device after 30 minutes of inactivity. Does not renew a server session for sync.',
        ar: 'يفتح الجهاز بعد ٣٠ دقيقة من عدم النشاط، لكنه لا يجدد جلسة الخادم اللازمة للمزامنة.',
      },
    },
  ],
};

const ADMIN_HELP: RoleHelpBlueprint<'admin'> = {
  role: 'admin',
  subtitle: {
    en: 'A plain guide to monitoring accounts, managing users, resetting passwords, and organizing placement.',
    ar: 'دليل مبسّط لمتابعة إحصاءات المؤسسة، وإدارة المستخدمين، وإعادة تعيين كلمات المرور، وتنظيم التوزيع.',
  },
  steps: [
    {
      id: 'admin-step-1',
      title: {
        en: '1. Stay connected',
        ar: '١. اعمل مع اتصال بالخادم',
      },
      body: {
        en: 'Admin console actions talk directly to the server and require an active connection.',
        ar: 'تتصل إجراءات لوحة الإدارة بالخادم مباشرة وتتطلب اتصالاً نشطاً بالشبكة.',
      },
    },
    {
      id: 'admin-step-2',
      title: {
        en: '2. Review figures and activity',
        ar: '٢. راجع الأرقام والأنشطة',
      },
      body: {
        en: 'Check account totals and recent administrative actions on the Dashboard.',
        ar: 'تابع إجمالي الحسابات وآخر الأنشطة الإدارية من «لوحة المعلومات».',
      },
    },
    {
      id: 'admin-step-3',
      title: {
        en: '3. Manage accounts and access',
        ar: '٣. أدر الحسابات والصلاحيات',
      },
      body: {
        en: 'Create or import users, reset passwords, suspend or reactivate accounts, and inspect user details.',
        ar: 'أنشئ الحسابات أو استوردها، وأعد تعيين كلمات المرور، وأوقف أو أعد تنشيط الحسابات، واطّلع على تفاصيل كل حساب.',
      },
    },
    {
      id: 'admin-step-4',
      title: {
        en: '4. Organize cohorts and courses',
        ar: '٤. نظّم الدفعات والمقررات',
      },
      body: {
        en: 'Group students into cohorts, link synced courses, preview impact, and confirm placement changes.',
        ar: 'جمّع الطلاب في دفعات، واربط المقررات المتزامنة، وراجع الأثر قبل تأكيد تغييرات التوزيع.',
      },
      cohortsOnly: true,
    },
  ],
  sections: [
    {
      id: 'admin-overview-section',
      title: {
        en: 'Dashboard and online requirements',
        ar: 'لوحة المعلومات ومتطلبات الاتصال',
      },
      icon: 'dashboard',
      topics: [
        {
          id: 'admin-online-requirement',
          title: {
            en: 'What needs a connection in the Admin Console',
            ar: 'ما الذي يتطلب اتصالاً بالإنترنت في لوحة الإدارة',
          },
          summary: {
            en: 'All account, password, and placement operations require the server.',
            ar: 'جميع عمليات الحسابات وكلمات المرور والتوزيع تتطلب اتصالاً مباشراً بالخادم.',
          },
          paragraphs: [
            {
              en: 'Unlike student study and educator authoring, administrative account operations cannot be queued offline. Loading dashboard figures, browsing users, creating or importing accounts, resetting passwords, suspending or reactivating users, and managing cohorts all require a live server response.',
              ar: 'على خلاف دراسة الطلاب وتأليف المعلمين، لا تُحفظ إجراءات إدارة الحسابات في طابور دون اتصال. يتطلب تحميل الإحصاءات، وتصفح المستخدمين، وإنشاء الحسابات أو استيرادها، وإعادة تعيين كلمات المرور، وإيقاف أو تنشيط الحسابات، وإدارة الدفعات استجابة مباشرة من الخادم.',
            },
            {
              en: 'If the connection fails, the screen displays an error banner with Try again, and unavailable dashboard counts show dashes (—) instead of zeros so you never misread missing data.',
              ar: 'عند انقطاع الاتصال، يظهر شريط خطأ مع زر «إعادة المحاولة»، وتظهر الإحصاءات غير المتاحة على شكل شرطة (—) بدلاً من الأصفار حتى لا تُقرأ البيانات الناقصة خطأً.',
            },
          ],
          note: {
            en: 'Resolving sync conflicts, viewing system health metrics, and checking database backup status are performed through server/API tools rather than this web console.',
            ar: 'تُجرى عمليات حل تعارضات المزامنة، ومراقبة صحة النظام، وفحص النسخ الاحتياطي لقاعدة البيانات عبر أدوات الخادم وواجهته البرمجية وليس من هذه اللوحة.',
          },
          tabId: 'adminDashboard',
        },
        {
          id: 'admin-dashboard-figures',
          title: {
            en: 'Dashboard figures and recent activity',
            ar: 'إحصاءات لوحة المعلومات والأنشطة الأخيرة',
          },
          summary: {
            en: 'Track student, educator, active, and suspended totals plus the audit feed.',
            ar: 'تابع أعداد الطلاب والمعلمين والحسابات النشطة والموقوفة وسجل الأنشطة الإدارية.',
          },
          paragraphs: [
            {
              en: 'Open Dashboard (Institution overview) to view live totals for Student accounts (includes suspended accounts), Educator accounts, Active accounts, and Suspended accounts. Select Refresh figures to fetch updated numbers.',
              ar: 'افتح «لوحة المعلومات» (نظرة عامة على المؤسسة) لعرض الأعداد الحية لـ«حسابات الطلاب» (تشمل الموقوفة)، و«حسابات المعلّمين»، و«الحسابات النشطة»، و«الحسابات الموقوفة». اضغط «تحديث الأرقام» لإعادة التحميل.',
            },
            {
              en: 'Recent administrative activity lists recent actions along with the actor (By), target account (For), and timestamp.',
              ar: 'يعرض قسم «آخر الأنشطة الإدارية» الإجراءات الحديثة مع اسم المنفّذ (بواسطة)، والحساب المعني (لصالح)، والتاريخ والوقت.',
            },
          ],
          tabId: 'adminDashboard',
        },
      ],
    },
    {
      id: 'admin-users-section',
      title: {
        en: 'Users, imports, passwords, and details',
        ar: 'المستخدمون والاستيراد وكلمات المرور والتفاصيل',
      },
      icon: 'userCog',
      topics: [
        {
          id: 'admin-create-import-users',
          title: {
            en: 'Creating and bulk-importing user accounts',
            ar: 'إنشاء الحسابات والاستيراد الجماعي بملف CSV',
          },
          summary: {
            en: 'Add accounts one by one or upload a UTF-8 CSV roster with recovery support.',
            ar: 'أنشئ الحسابات فردياً أو ارفع ملف CSV بترميز UTF-8 مع إمكانية استعادة النتائج عند انقطاع الرد.',
          },
          paragraphs: [
            {
              en: 'Open Users & Accounts to switch between the Students Directory and Educators Directory, search by name or email, and filter by Active or Suspended status.',
              ar: 'افتح «المستخدمون والحسابات» للتنقل بين دليل الطلاب ودليل المعلمين، والبحث بالاسم أو البريد الإلكتروني، والتصفية حسب الحالة (نشط أو موقوف).',
            },
          ],
          bullets: [
            {
              en: 'Add Account: enter Full Name, Email Address, role (Student or Educator), and choose either an auto-generated temporary password or a custom password (at least 6 characters). Copy and share credentials privately.',
              ar: 'إضافة حساب (Add Account): أدخل الاسم الكامل والبريد الإلكتروني والدور (طالب أو معلّم)، واختر توليد كلمة مرور مؤقتة أو تعيين كلمة مرور مخصصة (٦ أحرف على الأقل). انسخ بيانات الدخول وشاركها بشكل خاص.',
            },
            {
              en: 'Bulk Import CSV: download the Sample Template (headers: full_name, email, role, optional preferred_language), upload your CSV, review Created Accounts and Skipped Rows, and use Copy Credentials (CSV).',
              ar: 'الاستيراد الجماعي (Bulk Import CSV): نزّل القالب النموذجي (الأعمدة: full_name وemail وrole واختيارياً preferred_language)، ثم ارفع ملف CSV وراجع الحسابات المنشأة والصفوف المتخطاة واستخدم نسخ بيانات الدخول (Copy Credentials).',
            },
            {
              en: 'If the connection drops during CSV import: keep the dialog open and retry the same selected file within 15 minutes to recover the original result. Accounts whose password has already changed are marked and excluded from the copied CSV.',
              ar: 'إذا انقطع الاتصال أثناء الاستيراد: أبقِ النافذة مفتوحة وأعد رفع الملف نفسه خلال ١٥ دقيقة لاستعادة النتائج الأصلية. وتُستبعد الحسابات التي غيّر أصحابها كلمة مرورها من ملف بيانات الدخول.',
            },
            {
              en: 'First sign-in: users need an internet connection for their first sign-in. When cohort modes are active, new students and educators must set a personal password before using the app.',
              ar: 'أول تسجيل دخول: يحتاج المستخدمون إلى اتصال بالإنترنت عند الدخول لأول مرة. وفي وضعي الإعداد والتطبيق للدفعات، يجب عليهم اختيار كلمة مرور شخصية قبل بدء العمل.',
            },
          ],
          tabId: 'userManagement',
        },
        {
          id: 'admin-suspend-reactivate',
          title: {
            en: 'Suspending, reactivating, and forcing logout',
            ar: 'إيقاف الحسابات وإعادة تنشيطها وإنهاء الجلسات',
          },
          summary: {
            en: 'Block access without deleting unsent offline work, or end active sessions.',
            ar: 'أوقف الوصول دون حذف العمل المحلي غير المتزامن، أو أنهِ الجلسات النشطة.',
          },
          paragraphs: [
            {
              en: 'Open the actions menu on any user row—or inside Account details—to suspend, reactivate, or sign out all sessions.',
              ar: 'افتح قائمة «الإجراءات» في صف أي مستخدم — أو داخل «تفاصيل الحساب» — لإيقاف الحساب أو إعادة تنشيطه أو إنهاء جميع جلساته.',
            },
          ],
          bullets: [
            {
              en: 'Suspend Account: type SUSPEND to confirm. Active sessions are revoked immediately and sign-in and syncing are blocked, while any unsynced offline work on the user’s device is preserved.',
              ar: 'إيقاف الحساب: اكتب SUSPEND للتأكيد. تُلغى الجلسات النشطة فوراً ويُمنع تسجيل الدخول والمزامنة، مع بقاء أي عمل غير متزامن محفوظاً على جهاز المستخدم دون حذف.',
            },
            {
              en: 'Reactivate Account: restores sign-in and sync access for a suspended user.',
              ar: 'إعادة تنشيط الحساب: تعيد للمستخدم الموقوف صلاحية تسجيل الدخول والمزامنة.',
            },
            {
              en: 'Force Logout / Sign out all sessions: revokes all active server refresh sessions for that account.',
              ar: 'تسجيل الخروج من جميع الجلسات: يُلغي جميع جلسات التحديث النشطة على الخادم لهذا الحساب.',
            },
          ],
          tabId: 'userManagement',
        },
        {
          id: 'admin-password-resets',
          title: {
            en: 'Resetting user passwords safely',
            ar: 'إعادة تعيين كلمات المرور بأمان',
          },
          summary: {
            en: 'Generate a one-time temporary password or set a custom one, and guide users on local recovery.',
            ar: 'ولّد كلمة مرور مؤقتة تُعرض مرة واحدة أو عيّن كلمة مرور مخصصة، ووجّه المستخدم لاسترجاع عمله المحلي.',
          },
          paragraphs: [
            {
              en: 'Select Reset Password from a user’s menu or Account details. Choose Generate Random Temp Password (shown once—copy and share it privately) or Set Custom Password (minimum 6 characters). The account is flagged for a password change.',
              ar: 'اختر «إعادة تعيين كلمة المرور» من قائمة المستخدم أو من «تفاصيل الحساب». يمكنك توليد كلمة مرور مؤقتة عشوائية (تُعرض مرة واحدة، انسخها وشاركها بشكل خاص) أو تعيين كلمة مرور مخصصة من ٦ أحرف على الأقل. وتظهر علامة «طُلب تغيير كلمة المرور» على الحساب.',
            },
          ],
          note: {
            en: 'Remind users with unsent offline work not to clear browser data. After signing in with the new password, they can unlock their saved device work with their previous password under Recover saved work.',
            ar: 'نبّه المستخدمين الذين لديهم أعمال غير مرسلة ألا يمسحوا بيانات المتصفح؛ فبعد الدخول بكلمة المرور الجديدة يمكنهم فتح أعمالهم المحفوظة بكلمة مرورهم السابقة عبر «استرجاع العمل المحفوظ».',
          },
          tabId: 'userManagement',
        },
        {
          id: 'admin-user-detail',
          title: {
            en: 'Inspecting Account details',
            ar: 'مراجعة تفاصيل الحساب',
          },
          summary: {
            en: 'Review a user’s status, courses, recent submissions, and active sessions.',
            ar: 'اعرض حالة الحساب، ومقرراته، وتسليماته الأخيرة، وجلساته النشطة.',
          },
          paragraphs: [
            {
              en: 'Select View Detail on any user to open the Account details drawer. From here you can check their role, status, and password-change flag, run quick account actions, view their courses (taught, current, planned, or catalog), review Recent submissions with grades and sync status, and check Active refresh sessions.',
              ar: 'اختر عرض التفاصيل (View Detail) لأي مستخدم لفتح لوحة «تفاصيل الحساب». يمكنك من هنا التحقق من الدور وحالة الحساب وعلامة تغيير كلمة المرور، وتنفيذ «إجراءات الحساب» السريعة، ومعاينة المقررات، ومراجعة «التسليمات الأخيرة» مع الدرجات، ومعرفة عدد «جلسات التحديث النشطة».',
            },
          ],
          tabId: 'userManagement',
        },
      ],
    },
    {
      id: 'admin-cohorts-section',
      title: {
        en: 'Cohorts and student placement',
        ar: 'الدفعات وتوزيع الطلاب',
      },
      icon: 'graduationCap',
      cohortsOnly: true,
      topics: [
        {
          id: 'admin-cohorts-setup',
          title: {
            en: 'Creating cohorts, adding students, and assigning courses',
            ar: 'إنشاء الدفعات وإضافة الطلاب وإسناد المقررات',
          },
          summary: {
            en: 'Build a draft cohort, add students individually or by CSV, link synced courses, and activate.',
            ar: 'أنشئ مسودة دفعة، وأضف الطلاب فردياً أو عبر CSV، واربط المقررات المتزامنة، ثم فعّل الدفعة.',
          },
          paragraphs: [
            {
              en: 'Open Cohorts to manage student groups and course links together. Select Create a cohort and enter a name, unique code, academic term, and optional program. New cohorts start in Draft.',
              ar: 'افتح «الدفعات» لإدارة مجموعات الطلاب وربط المقررات معاً. اضغط «إنشاء دفعة» وأدخل اسم الدفعة والرمز الفريد والفصل الدراسي والبرنامج اختيارياً. تبدأ كل دفعة جديدة كـ«مسودة».',
            },
          ],
          bullets: [
            {
              en: 'Add students: search and check active students across pages, or match existing accounts from a CSV with an email column using Preview CSV. Right after creating or importing users, you can also select Add created students to a cohort.',
              ar: 'إضافة طلاب: ابحث وحدد الطلاب النشطين عبر الصفحات، أو طابق حسابات قائمة من ملف CSV يحتوي عمود email عبر «معاينة الملف». ويمكنك مباشرة بعد إنشاء أو استيراد الطلاب استخدام «إضافة الطلاب الجدد إلى دفعة».',
            },
            {
              en: 'Assign courses: link one or more synced courses to the cohort, or check linked courses and choose Unlink selected courses. Only courses already synced to the server appear in the picker.',
              ar: 'إسناد مقررات: اربط مقرراً أو أكثر بالدفعة، أو حدّد مقررات مرتبطة واختر «إلغاء ربط المقررات المحددة». لا تظهر في القائمة إلا المقررات المتزامنة مع الخادم.',
            },
            {
              en: 'Activate, archive, or restore: only Active cohorts grant course access. Activation requires at least one active student and one assigned course. Archive a cohort when finished, or Restore to draft before editing an archived cohort.',
              ar: 'التفعيل والأرشفة والاستعادة: تمنح الدفعات النشطة فقط صلاحية الوصول، ويتطلب «تفعيل الدفعة» طالباً نشطاً واحداً ومقرراً واحداً على الأقل. يمكنك «أرشفة الدفعة» عند الانتهاء أو «استعادة كمسودة» قبل تعديل دفعة مؤرشفة.',
            },
          ],
          tabId: 'cohorts',
          cohortsOnly: true,
        },
        {
          id: 'admin-cohorts-review-changes',
          title: {
            en: 'Reviewing impact and changing student memberships',
            ar: 'مراجعة أثر التغييرات وتعديل عضويات الطلاب',
          },
          summary: {
            en: 'Preview courses gained or lost before confirming, and transfer or update members.',
            ar: 'عاين المقررات المضافة والمفقودة قبل التأكيد، وانقل الطلاب أو عدّل حالة عضويتهم.',
          },
          paragraphs: [
            {
              en: 'Every placement or lifecycle change uses a two-step review. Select Review changes to inspect Courses gained, Courses lost, Courses retained, Students without courses, and affected students before selecting Confirm changes.',
              ar: 'يمر كل تغيير في الدفعة بمراجعة من خطوتين. اضغط «مراجعة التغييرات» لمعاينة «مقررات مضافة» و«مقررات مفقودة» و«مقررات مستمرة» و«طلاب بلا مقررات» والطلاب المعنيين قبل الضغط على «تأكيد التغييرات».',
            },
            {
              en: 'In the cohort’s Student register, select members to set their status (Active, Suspended, Withdrawn, Completed) or choose Transfer to move them to another active cohort. Each student keeps a course as long as at least one active cohort grants it.',
              ar: 'من «سجل الطلاب» داخل الدفعة، حدّد الأعضاء لتغيير حالة عضويتهم (نشط، موقوف، منسحب، مكتمل) أو اختر «نقل» لتحويلهم إلى دفعة نشطة أخرى. يحتفظ كل طالب بالمقرر ما دامت دفعة نشطة واحدة على الأقل تتيحه له.',
            },
          ],
          note: {
            en: 'In Preparation mode, students still see the full catalog while you organize cohorts and educators verify registers. On Dashboard, Student placement summarizes placed, awaiting, and suspended students.',
            ar: 'في وضع الإعداد، يواصل الطلاب رؤية كامل المقررات بينما تنظّم الدفعات ويتحقق المعلمون من السجلات. ويعرض قسم «توزيع الطلاب» في «لوحة المعلومات» ملخص الموزّعين والمنتظرين والموقوفين.',
          },
          tabId: 'cohorts',
          cohortsOnly: true,
        },
      ],
    },
    {
      id: 'admin-preferences-section',
      title: {
        en: 'Language, theme, and shortcuts',
        ar: 'اللغة والمظهر واختصارات لوحة المفاتيح',
      },
      icon: 'settings',
      topics: [
        {
          id: 'admin-language-theme',
          title: {
            en: 'Switching language, theme, and signing out',
            ar: 'تبديل اللغة والمظهر وتسجيل الخروج',
          },
          summary: {
            en: 'Top-bar controls for Arabic/English, dark mode, sign-out, and keyboard navigation.',
            ar: 'أزرار الشريط العلوي لتبديل العربية والإنجليزية والوضع الداكن وتسجيل الخروج واختصارات المفاتيح.',
          },
          paragraphs: [
            {
              en: 'Use the language switch (العربية / English) and theme button (Toggle Theme) in the top header at any time. Open your profile menu in the top corner to Sign Out.',
              ar: 'استخدم زر اللغة (English / العربية) وزر «تغيير المظهر» في الشريط العلوي في أي وقت، وافتح قائمة الملف الشخصي في الزاوية العلوية لاختيار «تسجيل الخروج».',
            },
            {
              en: 'On desktop keyboards, press Alt+1 for Dashboard and Alt+2 for Users & Accounts.',
              ar: 'على لوحة مفاتيح الحاسوب، اضغط Alt+1 للانتقال إلى «لوحة المعلومات» وAlt+2 للانتقال إلى «المستخدمون والحسابات».',
            },
          ],
        },
      ],
    },
  ],
  troubleshooting: [
    {
      id: 'admin-ts-dashes',
      question: {
        en: 'Why do Dashboard numbers show dashes (—) or fail to load?',
        ar: 'لماذا تظهر أرقام «لوحة المعلومات» كشرطة (—) أو يتعذّر تحميلها؟',
      },
      answer: [
        {
          en: 'The console could not reach the server. It displays dashes rather than zeros so missing figures are never mistaken for zero accounts. Check your connection and select Try again or Refresh figures.',
          ar: 'تعذّر اتصال اللوحة بالخادم، وتظهر الشرطة بدلاً من الصفر حتى لا تُفسَّر البيانات المفقودة على أنها صفر. تحقّق من اتصالك واضغط «إعادة المحاولة» أو «تحديث الأرقام».',
        },
      ],
      tabId: 'adminDashboard',
    },
    {
      id: 'admin-ts-csv-dropped',
      question: {
        en: 'My connection dropped during a Bulk Import CSV—what should I do?',
        ar: 'انقطع الاتصال أثناء الاستيراد الجماعي لملف CSV، ماذا أفعل؟',
      },
      answer: [
        {
          en: 'Keep the import window open and retry uploading the same selected file within 15 minutes to recover the original result and temporary passwords.',
          ar: 'اترك نافذة الاستيراد مفتوحة وأعد رفع الملف المحدد نفسه خلال ١٥ دقيقة لاستعادة النتائج الأصلية وكلمات المرور المؤقتة.',
        },
        {
          en: 'If the window was closed or 15 minutes passed, check Users & Accounts and reset passwords only for accounts that still need credentials.',
          ar: 'إذا أُغلقت النافذة أو مضت ١٥ دقيقة، فراجع دليل «المستخدمون والحسابات» وأعد تعيين كلمات المرور للحسابات التي ما زالت بحاجة إليها فقط.',
        },
      ],
      tabId: 'userManagement',
    },
    {
      id: 'admin-ts-suspend-work',
      question: {
        en: 'Will suspending a student or educator delete their unsent offline work?',
        ar: 'هل يؤدي إيقاف حساب طالب أو معلّم إلى حذف عمله غير المتزامن؟',
      },
      answer: [
        {
          en: 'No. Suspending immediately revokes active sessions and blocks sign-in and syncing, but local work saved on their device is not deleted. If you reactivate the account later, they can sign in and sync.',
          ar: 'لا. يُلغي الإيقاف الجلسات النشطة فوراً ويمنع تسجيل الدخول والمزامنة، لكن العمل المحفوظ على جهاز المستخدم لا يُحذف. وعند إعادة تنشيط الحساب لاحقاً يمكنه الدخول والمزامنة.',
        },
      ],
      tabId: 'userManagement',
    },
    {
      id: 'admin-ts-reset-offline-work',
      question: {
        en: 'A user has unsent offline work and forgot their password—what should I advise?',
        ar: 'نسي مستخدم كلمة مروره ولديه أعمال غير مرسلة على جهازه، بماذا أنصحه؟',
      },
      answer: [
        {
          en: 'Tell them to keep their browser data intact. Reset their password, share the new credentials privately, and explain that if they later remember their old password they can unlock the saved device work via Recover saved work.',
          ar: 'اطلب منه عدم مسح بيانات المتصفح. أعد تعيين كلمة مروره وشاركه بيانات الدخول الجديدة بشكل خاص، وأوضح له أنه إذا تذكّر كلمة مروره السابقة لاحقاً فبإمكانه فتح العمل المحفوظ عبر «استرجاع العمل المحفوظ».',
        },
      ],
      tabId: 'userManagement',
    },
    {
      id: 'admin-ts-course-missing-picker',
      question: {
        en: 'Why doesn’t a new course appear when assigning courses to a cohort?',
        ar: 'لماذا لا يظهر مقرر جديد عند إسناد المقررات إلى دفعة؟',
      },
      answer: [
        {
          en: 'Only courses already synced to the server appear in the course picker. Ask the educator to connect and sync their newly created course first, then search again in Assign courses.',
          ar: 'تظهر في قائمة اختيار المقررات فقط المقررات التي وصلت إلى الخادم. اطلب من المعلّم الاتصال ومزامنة مقرره الجديد أولاً، ثم أعد البحث في «إسناد مقررات».',
        },
      ],
      tabId: 'cohorts',
      cohortsOnly: true,
    },
    {
      id: 'admin-ts-cannot-activate',
      question: {
        en: 'Why is Activate cohort disabled on a draft cohort?',
        ar: 'لماذا زر «تفعيل الدفعة» غير متاح لمسودة دفعة؟',
      },
      answer: [
        {
          en: 'Activation requires at least one active student and at least one assigned course. Add both, confirm those changes, and Activate cohort will become available.',
          ar: 'يتطلب التفعيل وجود طالب نشط واحد على الأقل ومقرر مسند واحد على الأقل. أضفهما وأكّد التغييرات وسيصبح زر «تفعيل الدفعة» متاحاً.',
        },
      ],
      tabId: 'cohorts',
      cohortsOnly: true,
    },
  ],
  glossary: [
    {
      id: 'gloss-adm-offline',
      term: { en: 'Offline', ar: 'دون اتصال' },
      definition: {
        en: 'Students and educators can study, author, and grade without internet, while admin account operations require a server connection.',
        ar: 'يمكن للطلاب والمعلمين الدراسة والتأليف والتقييم دون إنترنت، بينما تتطلب إجراءات إدارة الحسابات اتصالاً بالخادم.',
      },
    },
    {
      id: 'gloss-adm-sync',
      term: { en: 'Sync', ar: 'المزامنة' },
      definition: {
        en: 'How student and educator devices send saved work to the server and fetch updated courses and grades when online.',
        ar: 'عملية إرسال الأعمال المحفوظة من أجهزة الطلاب والمعلمين إلى الخادم وتنزيل المقررات والدرجات المحدّثة عند الاتصال.',
      },
    },
    {
      id: 'gloss-adm-queue',
      term: { en: 'Sync Queue', ar: 'طابور المزامنة' },
      definition: {
        en: 'The list of unsent changes stored on a student or educator device waiting for connection and confirmation.',
        ar: 'قائمة التغييرات غير المرسلة المحفوظة على جهاز الطالب أو المعلّم بانتظار الاتصال والتأكيد.',
      },
    },
    {
      id: 'gloss-adm-draft',
      term: { en: 'Draft', ar: 'مسودة' },
      definition: {
        en: 'Unsent work on a learner’s device, or a cohort that is still being prepared and does not yet grant access.',
        ar: 'عمل غير مُسلَّم على جهاز الطالب، أو دفعة ما زالت قيد الإعداد ولم تمنح صلاحية وصول بعد.',
      },
    },
    {
      id: 'gloss-adm-delivered',
      term: { en: 'Submitted / Delivered', ar: 'تم التسليم / تم الاستلام' },
      definition: {
        en: 'Work confirmed by the server with a sequence receipt, visible in the user’s Recent submissions.',
        ar: 'عمل أكّد الخادم استلامه برقم تسلسل، ويظهر في «التسليمات الأخيرة» داخل تفاصيل الحساب.',
      },
    },
    {
      id: 'gloss-adm-suspended',
      term: { en: 'Suspended account', ar: 'حساب موقوف' },
      definition: {
        en: 'An account whose sessions are revoked and access is blocked without deleting local work on the user’s device.',
        ar: 'حساب أُلغيت جلساته ومُنع وصوله ومزامنته دون حذف العمل المحفوظ على جهاز صاحبه.',
      },
    },
    {
      id: 'gloss-adm-cohort',
      term: { en: 'Cohort', ar: 'الدفعة' },
      definition: {
        en: 'A group of students linked to one or more courses so enrollment can be managed and reviewed together.',
        ar: 'مجموعة من الطلاب ترتبط بمقرر أو أكثر لإدارة التسجيل ومراجعة أثر التغييرات معاً.',
      },
      cohortsOnly: true,
    },
  ],
};

export const HELP_BLUEPRINTS: { readonly [R in HelpRole]: RoleHelpBlueprint<R> } = {
  student: STUDENT_HELP,
  educator: EDUCATOR_HELP,
  admin: ADMIN_HELP,
};

function buildSearchHaystack(parts: readonly (BilingualText | undefined)[]): string {
  const combined = parts
    .filter((p): p is BilingualText => Boolean(p))
    .flatMap(p => [p.en, p.ar])
    .join(' ');
  return normalizeSearchText(combined);
}

export function getHelpContent(
  role: HelpRole,
  language: Language,
  cohortsEnabled = false,
): ResolvedRoleHelp {
  const blueprint = HELP_BLUEPRINTS[role];
  const allowCohortItem = (cohortsOnly?: boolean) => !cohortsOnly || cohortsEnabled;

  const steps: ResolvedHelpStep[] = blueprint.steps
    .filter(step => allowCohortItem(step.cohortsOnly))
    .map(step => ({
      id: step.id,
      title: step.title[language],
      body: step.body[language],
    }));

  const offlineChecklist: ResolvedChecklistItem[] = (blueprint.offlineChecklist ?? []).map(item => ({
    id: item.id,
    text: item.text[language],
  }));

  const sections: ResolvedHelpSection[] = blueprint.sections
    .filter(section => allowCohortItem(section.cohortsOnly))
    .map(section => ({
      id: section.id,
      title: section.title[language],
      icon: section.icon,
      topics: section.topics
        .filter(topic => allowCohortItem(topic.cohortsOnly))
        .map(topic => ({
          id: topic.id,
          title: topic.title[language],
          summary: topic.summary[language],
          paragraphs: topic.paragraphs.map(p => p[language]),
          bullets: (topic.bullets ?? []).map(b => b[language]),
          note: topic.note?.[language],
          tabId: topic.tabId,
          searchText: buildSearchHaystack([
            section.title,
            topic.title,
            topic.summary,
            ...topic.paragraphs,
            ...(topic.bullets ?? []),
            topic.note,
            topic.keywords,
          ]),
        })),
    }))
    .filter(section => section.topics.length > 0);

  const troubleshooting: ResolvedTroubleshootingItem[] = blueprint.troubleshooting
    .filter(item => allowCohortItem(item.cohortsOnly))
    .map(item => ({
      id: item.id,
      question: item.question[language],
      answer: item.answer.map(p => p[language]),
      tabId: item.tabId,
      searchText: buildSearchHaystack([item.question, ...item.answer]),
    }));

  const glossary: ResolvedGlossaryEntry[] = blueprint.glossary
    .filter(entry => allowCohortItem(entry.cohortsOnly))
    .map(entry => ({
      id: entry.id,
      term: entry.term[language],
      definition: entry.definition[language],
      searchText: buildSearchHaystack([entry.term, entry.definition]),
    }));

  return {
    role,
    subtitle: blueprint.subtitle[language],
    steps,
    offlineChecklist,
    sections,
    troubleshooting,
    glossary,
  };
}

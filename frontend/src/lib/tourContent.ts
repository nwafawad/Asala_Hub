import type { HelpRole } from '@/components/help/HelpView';
import { dictionary, type Language } from './dictionary';

const { en, ar } = dictionary;

export function tourLabels(t: typeof en) {
  return {
    dashboard: t.nav.dashboard,
    courses: t.nav.courses,
    assignments: t.nav.assignments,
    myWork: t.myWork.title,
    settings: t.nav.settings,
    curriculum: t.educator.nav.curriculumBuilder,
    gradeBook: t.educator.nav.gradeBook,
    roster: t.educator.nav.cohortRoster,
    analytics: t.educator.nav.performanceAnalytics,
    syncQueue: t.nav.syncQueue,
    sync: t.syncStatus.statusTitle,
    language: t.actions.switchLanguage,
    adminDashboard: t.admin.navDashboard,
    userManagement: t.admin.navUsers,
    cohorts: t.placement.tab,
    help: t.help.title,
  };
}

type Step = { target: keyof ReturnType<typeof tourLabels> } & Record<Language, string>;

const language: Step = {
  target: 'language',
  en: `Use the language button at the top of the screen to switch to Arabic. Try “${en.actions.switchLanguage}” here in the tour. You’ll stay on this step.`,
  ar: `يمكنك تغيير لغة المنصة من زر اللغة أعلى الشاشة. جرّب اختيار «${ar.actions.switchLanguage}» هنا في الجولة. ستبقى في الخطوة نفسها.`,
};

const settings: Step = {
  target: 'settings',
  en: 'Before going offline, set a four-digit PIN to unlock this session on this device. Keep your password handy. You may need it to sign in again or send work.',
  ar: 'قبل انقطاع الاتصال، اختر رمزًا من أربعة أرقام لفتح الشاشة إذا قُفلت أثناء هذه الجلسة. احتفظ بكلمة المرور، فقد تحتاج إليها لتسجيل الدخول أو إرسال عملك.',
};

const help: Step = {
  target: 'help',
  en: `Open ${en.help.title} in the menu for instructions you can read offline. Choose “${en.tour.start}” there to see these steps again.`,
  ar: `ستجد في «${ar.help.title}» شرحًا يمكنك قراءته دون اتصال. وللعودة إلى هذه الخطوات في أي وقت، اختر «${ar.tour.start}».`,
};

const tours: Record<HelpRole, Step[]> = {
  student: [
    {
      target: 'dashboard',
      en: `Check upcoming deadlines here. Open ${en.nav.progress} to see how many lessons you’ve finished in each course.`,
      ar: `تعرّف هنا على مواعيد تسليم التكليفات القادمة. وفي «${ar.nav.progress}» يمكنك معرفة عدد الدروس التي أنهيتها في كل مقرر.`,
    },
    {
      target: 'courses',
      en: `While online, choose “${en.studentAccess.refresh}”. Open the courses and lessons you’ll need. You can read saved lessons, take notes and answer quizzes offline. Hosted recordings need a connection.`,
      ar: `قبل انقطاع الاتصال، اختر «${ar.studentAccess.refresh}» وافتح المقررات والدروس التي تحتاجها. يمكنك قراءة الدروس المحفوظة وتدوين ملاحظاتك وحل الاختبارات دون اتصال. أمّا التسجيلات المستضافة فتحتاج إلى اتصال.`,
    },
    settings,
    {
      target: 'assignments',
      en: `Write your answer or attach a file. A draft stays on this device. Choose “${en.assignmentPage.submitButton}” when you’re ready. “${en.syncStatus.queued}” means your answer is still waiting to be sent.`,
      ar: `اكتب إجابتك أو أرفق ملفًا. تبقى المسودة على جهازك. عندما تنتهي، اختر «${ar.assignmentPage.submitButton}». إذا ظهر «${ar.syncStatus.queued}» فإجابتك ما زالت تنتظر الإرسال.`,
    },
    {
      target: 'sync',
      en: `When you reconnect, keep the app open and unlocked. If you see “${en.syncStatus.signIn}”, choose it and enter your password. Check ${en.nav.syncQueue} if work is still waiting.`,
      ar: `عند عودة الاتصال، اترك المنصة مفتوحة والشاشة غير مقفلة. إذا ظهر «${ar.syncStatus.signIn}» فاضغط عليه وأدخل كلمة المرور. راجع «${ar.nav.syncQueue}» إذا تأخر الإرسال.`,
    },
    {
      target: 'myWork',
      en: `Look for “${en.myWork.synced}” here or “${en.syncStatus.submitted}” on the assignment. This confirms the receiving server has your answer. Open the item here to read feedback when it arrives.`,
      ar: `تأكّد من ظهور «${ar.myWork.synced}» هنا أو «${ar.syncStatus.submitted}» في صفحة التكليف. هذا يعني أن إجابتك وصلت إلى الخادم. افتح العمل هنا لقراءة ملاحظات المعلّم عند وصولها.`,
    },
    language,
    help,
  ],
  educator: [
    {
      target: 'curriculum',
      en: `Select a course or choose “${en.educator.curriculum.newCourse}”. Use “${en.educator.curriculum.addLearningModule}” to add a lesson or a practice quiz. You can write and save lessons offline.`,
      ar: `اختر أحد مقرراتك أو اضغط على «${ar.educator.curriculum.newCourse}». اختر «${ar.educator.curriculum.addLearningModule}» لإعداد درس أو اختبار تدريبي. يمكنك كتابة الدروس وحفظها دون اتصال.`,
    },
    {
      target: 'curriculum',
      en: `For work you’ll grade, choose “${en.educator.curriculum.addAssignment}”. Write instructions for an assignment or create a graded quiz. Save your work, then reconnect to send it.`,
      ar: `إذا أردت رصد درجة للعمل، فاختر «${ar.educator.curriculum.addAssignment}». اكتب تعليمات التكليف أو أعدّ اختبارًا له درجة. احفظ عملك واتصل بالشبكة لإرساله.`,
    },
    {
      target: 'gradeBook',
      en: `Open a submission, enter a score and add feedback. You can grade saved answers offline. “${en.educator.gradeBook.awaitingSync}” means the server has yet to confirm the grade.`,
      ar: `افتح إجابة الطالب وأدخل الدرجة وأضف ملاحظاتك. يمكنك تصحيح الإجابات المحفوظة دون اتصال. تعني عبارة «${ar.educator.gradeBook.awaitingSync}» أن الخادم لم يؤكّد الدرجة بعد.`,
    },
    {
      target: 'roster',
      en: 'If your institution uses this register, select a course and search by name or email. Offline, you see the last saved list. Ask an administrator to change enrollment.',
      ar: 'إذا كان السجل متاحًا في مؤسستك، فاختر مقررًا وابحث بالاسم أو البريد الإلكتروني. عند انقطاع الاتصال تظهر آخر قائمة محفوظة. لتعديل التسجيل، تواصل مع المسؤول.',
    },
    {
      target: 'analytics',
      en: `With a register, you can check submissions and average grades by assignment. If missing work says “${en.educator.analytics.unknown}”, reconnect and choose “${en.educator.courseFilters.refresh}” before following up.`,
      ar: `إذا توفر السجل، يمكنك متابعة التسليمات ومتوسط الدرجات لكل تكليف. إذا ظهر «${ar.educator.analytics.unknown}» لعدد من لم يسلّموا، فاتصل بالشبكة واختر «${ar.educator.courseFilters.refresh}» قبل التواصل مع الطلاب.`,
    },
    {
      target: 'syncQueue',
      en: `Check which changes are waiting or failed. Keep the app open and unlocked when you reconnect. If “${en.syncStatus.signIn}” appears at the top, choose it and enter your password.`,
      ar: `راجع التغييرات التي تنتظر الإرسال أو تعذّر إرسالها. عند عودة الاتصال اترك المنصة مفتوحة والشاشة غير مقفلة. إذا ظهر «${ar.syncStatus.signIn}» أعلى الشاشة، فاختره وأدخل كلمة المرور.`,
    },
    settings,
    help,
  ],
  admin: [
    {
      target: 'adminDashboard',
      en: `Check account totals and “${en.placementReport.audit}”. You need a connection to refresh these figures and make administrative changes. Changes won’t wait in a queue offline.`,
      ar: `راجع أعداد الحسابات وقسم «${ar.placementReport.audit}». تحتاج إلى اتصال لتحديث الأرقام وإجراء التغييرات الإدارية. لا تُحفظ هذه التغييرات لإرسالها لاحقًا عند انقطاع الاتصال.`,
    },
    {
      target: 'userManagement',
      en: 'Choose “Add Account” for one person. To find an existing account, search by name or email. Open the menu beside the person to suspend or reactivate their account.',
      ar: 'لإنشاء حساب لشخص واحد اختر «Add Account». يمكنك البحث عن حساب بالاسم أو البريد الإلكتروني. افتح القائمة بجانب الاسم لإيقاف الحساب أو إعادة تفعيله.',
    },
    {
      target: 'userManagement',
      en: 'For a class list, choose “Bulk Import CSV”. Download “Sample Template” to see the columns. After uploading, check which accounts were created before closing the window.',
      ar: 'لإضافة مجموعة من الحسابات، اختر «Bulk Import CSV». نزّل النموذج من «Sample Template» لمعرفة الأعمدة المطلوبة. بعد رفع الملف، راجع الحسابات التي أُنشئت قبل إغلاق النافذة.',
    },
    {
      target: 'userManagement',
      en: 'Give each person only their own temporary password, in private. If someone needs a new password, check their email address first. Then choose “Reset Password” from their account menu.',
      ar: 'سلّم كل شخص كلمة مروره المؤقتة على انفراد. إذا احتاج إلى كلمة مرور جديدة، فتحقّق أولًا من بريده الإلكتروني، ثم اختر «Reset Password» من قائمة حسابه.',
    },
    {
      target: 'cohorts',
      en: `Open a cohort. Choose “${en.placement.addStudents}” to select students and “${en.placement.assignCourses}” to link courses. Review the effect of each change before confirming it.`,
      ar: `افتح الدفعة واختر «${ar.placement.addStudents}» لتحديد الطلاب، و«${ar.placement.assignCourses}» لربط المقررات بالدفعة. راجع أثر كل تغيير قبل تأكيده.`,
    },
    language,
    help,
  ],
};

export function tourSteps(role: HelpRole, cohortsEnabled = false) {
  return tours[role].filter(step => step.target !== 'cohorts' || cohortsEnabled);
}

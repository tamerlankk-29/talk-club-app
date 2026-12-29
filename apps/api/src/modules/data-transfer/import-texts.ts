import type { Locale } from '../../common/utils/locale';

/** Reasons and notes the import screen shows, in the language of the person importing. */
export interface ImportTexts {
  missingName: string;
  missingPhone: string;
  invalidPhone: (value: string) => string;
  phoneOrEmail: string;
  invalidDate: (value: string) => string;
  invalidAmount: (value: string) => string;
  noClient: (phone: string) => string;
  noMethod: (code: string) => string;
  noBalance: (value: string) => string;
  noExpiry: (value: string) => string;
  noMembershipName: string;
  frozen: string;
  usedHere: string;
  cancelledThere: string;
  noTime: string;
  teacherBusy: (name: string, when: string) => string;
  manySessions: (when: string) => string;
  otherSessionThen: string;
  dbError: string;
  inactiveMemberships: (n: number) => string;
  planMatched: (type: string, plan: string) => string;
  planCreated: (type: string) => string;
  futureWithVisit: (n: number) => string;
  futureWithoutMembership: (n: number) => string;
  sessionsCreated: (n: number) => string;
  teacherCreated: (name: string) => string;
  pastUnmarked: (n: number) => string;
  missingColumns: (names: string, inFile: string) => string;
  expiryNeeded: string;
  validUntilPast: string;
  sharedExpiry: (n: number, until: string) => string;
  firstVisitExpiry: (n: number, days: number) => string;
  notStarted: (n: number, days: number) => string;
  firstVisitUnknown: string;
  lateExpiry: (n: number, until: string) => string;
  firstVisitExpiryOver: (date: string) => string;
  column: { phone: string; balance: string; expiry: string; date: string; amount: string; name: string };
}

export const IMPORT_TEXTS: Record<Locale, ImportTexts> = {
  en: {
    missingName: 'No client name',
    missingPhone: 'No phone number',
    invalidPhone: (v) => `Phone number not recognised: "${v}"`,
    phoneOrEmail: 'A phone number or email is needed to avoid duplicates',
    invalidDate: (v) => `Date not recognised: "${v}"`,
    invalidAmount: (v) => `Amount not recognised: "${v}"`,
    noClient: (p) => `No client with phone ${p}. Import clients first`,
    noMethod: (c) => `Payment method ${c} is not set up`,
    noBalance: (v) => `Remaining visits not recognised: "${v}". Add this membership by hand`,
    noExpiry: (v) => `Expiry date not recognised: "${v}". Add this membership by hand`,
    noMembershipName: 'No membership name',
    frozen: 'The membership is frozen in Altegio. Add it by hand when the client returns',
    usedHere: 'This membership is already in use here, so its balance was not changed',
    cancelledThere: 'Cancelled in Altegio but still booked here. Cancel it by hand if that is right',
    noTime: 'An upcoming booking has no start time',
    teacherBusy: (n, w) => `${n} already has another session at ${w}`,
    manySessions: (w) => `Several sessions start at ${w} and the teacher is not clear. Book the client by hand`,
    otherSessionThen: 'The client is already booked for another session at this time',
    dbError: 'This row could not be saved',
    inactiveMemberships: (n) => `Memberships not transferred because they have expired, have no visits left or were refunded: ${n}`,
    planMatched: (t, p) => `"${t}" uses the plan ${p}`,
    planCreated: (t) => `"${t}" is not among your plans: a hidden plan is created for it, valid for every session`,
    futureWithVisit: (n) => `Upcoming bookings that use a visit from a membership: ${n}`,
    futureWithoutMembership: (n) => `Upcoming bookings of clients without a suitable membership (booked free of charge, check payment): ${n}`,
    sessionsCreated: (n) => `Upcoming sessions missing from the schedule and added to it: ${n}`,
    teacherCreated: (n) => `Teacher "${n}" is not in the app: a hidden profile is created`,
    pastUnmarked: (n) => `Past visits without an attendance mark in Altegio, counted as attended: ${n}`,
    expiryNeeded: 'The file has no expiry dates. Choose how long these memberships are valid',
    firstVisitExpiry: (n, d) => `Memberships that are valid for ${d} days from the first visit: ${n}`,
    notStarted: (n, d) => `Memberships without visits yet: ${n}. Their ${d} days start with the first session here`,
    firstVisitUnknown: 'Visits were used, but the file does not say when the first one was. Enter a date for such memberships',
    lateExpiry: (n, d) => `Memberships started earlier but still active in Altegio, valid until ${d}: ${n}`,
    firstVisitExpiryOver: (d) => `Active in Altegio, but counted from the first visit it ended on ${d}. Enter a date for such memberships`,
    validUntilPast: 'The date until which memberships are valid must be in the future',
    sharedExpiry: (n, d) => `Memberships that get the expiry date ${d}, because the file has none: ${n}`,
    missingColumns: (c, f) => `The file has no column for: ${c}. Columns in the file: ${f}`,
    column: { phone: 'phone', balance: 'remaining visits', expiry: 'expiry date', date: 'date', amount: 'amount', name: 'name' },
  },
  ru: {
    missingName: 'Нет имени клиента',
    missingPhone: 'Нет номера телефона',
    invalidPhone: (v) => `Не удалось прочитать телефон: «${v}»`,
    phoneOrEmail: 'Нужен телефон или почта, чтобы не создать дубль',
    invalidDate: (v) => `Не удалось прочитать дату: «${v}»`,
    invalidAmount: (v) => `Не удалось прочитать сумму: «${v}»`,
    noClient: (p) => `Нет клиента с телефоном ${p}. Сначала импортируйте клиентов`,
    noMethod: (c) => `Способ оплаты ${c} не настроен`,
    noBalance: (v) => `Не удалось прочитать остаток посещений: «${v}». Добавьте этот абонемент вручную`,
    noExpiry: (v) => `Не удалось прочитать срок действия: «${v}». Добавьте этот абонемент вручную`,
    noMembershipName: 'Нет названия абонемента',
    frozen: 'Абонемент заморожен в Altegio. Добавьте его вручную, когда клиент вернётся',
    usedHere: 'Этим абонементом уже пользуются здесь, поэтому остаток не изменён',
    cancelledThere: 'В Altegio запись отменена, а здесь она действует. Если всё верно, отмените её вручную',
    noTime: 'У будущей записи нет времени начала',
    teacherBusy: (n, w) => `У преподавателя ${n} уже есть другое занятие: ${w}`,
    manySessions: (w) => `На ${w} назначено несколько занятий, и непонятно, к какому преподавателю запись. Запишите клиента вручную`,
    otherSessionThen: 'Клиент уже записан на другое занятие в это время',
    dbError: 'Не удалось сохранить эту строку',
    inactiveMemberships: (n) => `Не перенесены абонементы, которые истекли, закончились или возвращены: ${n}`,
    planMatched: (t, p) => `«${t}» соответствует тарифу ${p}`,
    planCreated: (t) => `«${t}» нет среди ваших тарифов: для него создаётся скрытый тариф, он подходит для всех занятий`,
    futureWithVisit: (n) => `Будущие записи, за которые списано посещение с абонемента: ${n}`,
    futureWithoutMembership: (n) => `Будущие записи клиентов без подходящего абонемента (записаны бесплатно, проверьте оплату): ${n}`,
    sessionsCreated: (n) => `Будущие занятия, которых не было в расписании, поэтому они добавлены: ${n}`,
    teacherCreated: (n) => `Преподавателя «${n}» нет в приложении: для него создаётся скрытый профиль`,
    pastUnmarked: (n) => `Прошлые визиты без отметки в Altegio, засчитаны как посещённые: ${n}`,
    expiryNeeded: 'В файле нет срока действия абонементов. Укажите, сколько они действуют',
    firstVisitExpiry: (n, d) => `Абонементы со сроком ${d} дн. от первого посещения: ${n}`,
    notStarted: (n, d) => `Абонементы без посещений: ${n}. Их срок, ${d} дн., начнётся с первого занятия в приложении`,
    firstVisitUnknown: 'Посещения уже списывались, но в файле нет даты первого. Укажите дату для таких абонементов',
    lateExpiry: (n, d) => `Абонементы, начатые раньше, но ещё действующие в Altegio, со сроком до ${d}: ${n}`,
    firstVisitExpiryOver: (d) => `В Altegio действует, но от первого посещения срок закончился ${d}. Укажите дату для таких абонементов`,
    validUntilPast: 'Дата, до которой действуют абонементы, должна быть в будущем',
    sharedExpiry: (n, d) => `Абонементы, которым ставится срок до ${d}, потому что в файле его нет: ${n}`,
    missingColumns: (c, f) => `В файле не найден столбец: ${c}. Столбцы файла: ${f}`,
    column: { phone: 'телефон', balance: 'остаток посещений', expiry: 'срок действия', date: 'дата', amount: 'сумма', name: 'имя' },
  },
  kk: {
    missingName: 'Клиенттің аты жоқ',
    missingPhone: 'Телефон нөмірі жоқ',
    invalidPhone: (v) => `Телефонды оқу мүмкін болмады: «${v}»`,
    phoneOrEmail: 'Қайталанбауы үшін телефон немесе пошта керек',
    invalidDate: (v) => `Күнді оқу мүмкін болмады: «${v}»`,
    invalidAmount: (v) => `Соманы оқу мүмкін болмады: «${v}»`,
    noClient: (p) => `${p} телефонымен клиент жоқ. Алдымен клиенттерді импорттаңыз`,
    noMethod: (c) => `${c} төлем тәсілі бапталмаған`,
    noBalance: (v) => `Қалған келу санын оқу мүмкін болмады: «${v}». Бұл абонементті қолмен қосыңыз`,
    noExpiry: (v) => `Жарамдылық мерзімін оқу мүмкін болмады: «${v}». Бұл абонементті қолмен қосыңыз`,
    noMembershipName: 'Абонемент атауы жоқ',
    frozen: 'Абонемент Altegio-да тоқтатылған. Клиент оралғанда қолмен қосыңыз',
    usedHere: 'Бұл абонемент осында қолданылып жүр, сондықтан қалдығы өзгертілмеді',
    cancelledThere: 'Altegio-да жазылу тоқтатылған, ал мұнда әлі бар. Дұрыс болса, оны қолмен тоқтатыңыз',
    noTime: 'Алдағы жазылудың басталу уақыты жоқ',
    teacherBusy: (n, w) => `${n} мұғалімінің бұл уақытта басқа сабағы бар: ${w}`,
    manySessions: (w) => `${w} уақытына бірнеше сабақ қойылған, мұғалімі анық емес. Клиентті қолмен жазыңыз`,
    otherSessionThen: 'Клиент бұл уақытта басқа сабаққа жазылған',
    dbError: 'Бұл жолды сақтау мүмкін болмады',
    inactiveMemberships: (n) => `Мерзімі өткен, келуі қалмаған немесе қайтарылған абонементтер көшірілмеді: ${n}`,
    planMatched: (t, p) => `«${t}» ${p} тарифіне сәйкес келеді`,
    planCreated: (t) => `«${t}» тарифтеріңіздің арасында жоқ: ол үшін барлық сабаққа жарайтын жасырын тариф құрылады`,
    futureWithVisit: (n) => `Абонементтен келу есептелген алдағы жазылулар: ${n}`,
    futureWithoutMembership: (n) => `Жарамды абонементі жоқ клиенттердің алдағы жазылулары (тегін жазылды, төлемін тексеріңіз): ${n}`,
    sessionsCreated: (n) => `Кестеде болмаған, сондықтан қосылған алдағы сабақтар: ${n}`,
    teacherCreated: (n) => `«${n}» мұғалімі қолданбада жоқ: жасырын профиль құрылады`,
    pastUnmarked: (n) => `Altegio-да белгіленбеген өткен келулер қатысқан деп есептелді: ${n}`,
    expiryNeeded: 'Файлда абонементтердің мерзімі жоқ. Олардың қанша уақыт жарамды екенін көрсетіңіз',
    firstVisitExpiry: (n, d) => `Бірінші келуден бастап ${d} күн жарамды абонементтер: ${n}`,
    notStarted: (n, d) => `Әлі келу болмаған абонементтер: ${n}. Олардың ${d} күндік мерзімі қосымшадағы бірінші сабақтан басталады`,
    firstVisitUnknown: 'Келулер пайдаланылған, бірақ файлда біріншісінің күні жоқ. Мұндай абонементтер үшін күнді көрсетіңіз',
    lateExpiry: (n, d) => `Бұрын басталған, бірақ Altegio-да әлі жарамды, ${d} дейінгі абонементтер: ${n}`,
    firstVisitExpiryOver: (d) => `Altegio-да жарамды, бірақ бірінші келуден бастап есептегенде мерзімі ${d} аяқталған. Мұндай абонементтер үшін күнді көрсетіңіз`,
    validUntilPast: 'Абонементтер жарамды болатын күн болашақта болуы керек',
    sharedExpiry: (n, d) => `Файлда мерзімі болмағандықтан, ${d} дейін жарамды болатын абонементтер: ${n}`,
    missingColumns: (c, f) => `Файлда мына баған табылмады: ${c}. Файлдағы бағандар: ${f}`,
    column: { phone: 'телефон', balance: 'қалған келу саны', expiry: 'жарамдылық мерзімі', date: 'күні', amount: 'сома', name: 'аты' },
  },
};

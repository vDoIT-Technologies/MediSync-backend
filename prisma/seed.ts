import 'dotenv/config'
import argon2 from 'argon2'
import { prisma, basePrisma } from '../src/config/db.js'

const DEMO_PASSWORD = 'Demo@1234'

const MEDICINES: [string, string, string, boolean?][] = [
  ['Paracetamol', '650 mg', 'Tablet', true],
  ['Paracetamol', '500 mg', 'Tablet'],
  ['Amoxicillin', '500 mg', 'Capsule', true],
  ['Amoxicillin + Clavulanic acid', '625 mg', 'Tablet', true],
  ['Azithromycin', '500 mg', 'Tablet', true],
  ['Cetirizine', '10 mg', 'Tablet', true],
  ['Levocetirizine', '5 mg', 'Tablet'],
  ['Montelukast + Levocetirizine', '10/5 mg', 'Tablet'],
  ['Pantoprazole', '40 mg', 'Tablet', true],
  ['Omeprazole', '20 mg', 'Capsule'],
  ['Domperidone', '10 mg', 'Tablet'],
  ['Ondansetron', '4 mg', 'Tablet'],
  ['Ibuprofen', '400 mg', 'Tablet'],
  ['Diclofenac', '50 mg', 'Tablet'],
  ['Metformin', '500 mg', 'Tablet', true],
  ['Metformin SR', '1000 mg', 'Tablet'],
  ['Glimepiride', '1 mg', 'Tablet'],
  ['Amlodipine', '5 mg', 'Tablet', true],
  ['Telmisartan', '40 mg', 'Tablet', true],
  ['Atorvastatin', '10 mg', 'Tablet'],
  ['Rosuvastatin', '10 mg', 'Tablet'],
  ['Losartan', '50 mg', 'Tablet'],
  ['Salbutamol inhaler', '100 mcg', 'Inhaler'],
  ['Budesonide inhaler', '200 mcg', 'Inhaler'],
  ['ORS', '21 g', 'Sachet', true],
  ['Zinc', '20 mg', 'Tablet'],
  ['Vitamin D3', '60000 IU', 'Capsule'],
  ['Calcium + Vitamin D3', '500 mg', 'Tablet'],
  ['Iron + Folic acid', '100 mg', 'Tablet'],
  ['Dextromethorphan syrup', '10 mg/5 ml', 'Syrup'],
  ['Ambroxol syrup', '15 mg/5 ml', 'Syrup'],
  ['Paracetamol syrup', '250 mg/5 ml', 'Syrup'],
  ['Cefixime', '200 mg', 'Tablet'],
  ['Doxycycline', '100 mg', 'Capsule'],
  ['Metronidazole', '400 mg', 'Tablet'],
  ['Fluconazole', '150 mg', 'Tablet'],
  ['Clotrimazole cream', '1%', 'Cream'],
  ['Mupirocin ointment', '2%', 'Ointment'],
  ['Prednisolone', '10 mg', 'Tablet'],
  ['Thyroxine', '50 mcg', 'Tablet'],
]

const PATIENTS: [
  string,
  string,
  string | null,
  'male' | 'female',
  string | null,
  string[],
  string[],
][] = [
  ['Meera Iyer', '+919800000001', '1988-04-12', 'female', 'B+', ['Penicillin'], ['Hypothyroidism']],
  ['Aarav Iyer', '+919800000001', '2017-09-03', 'male', 'B+', [], ['Asthma']],
  ['Rohan Gupta', '+919800000002', '1975-01-22', 'male', 'O+', [], ['Type 2 diabetes', 'Hypertension']],
  ['Sneha Kulkarni', '+919800000003', '1995-07-30', 'female', 'A+', ['Sulfa drugs'], []],
  ['Imran Shaikh', '+919800000004', '1982-11-05', 'male', 'AB+', [], ['Hypertension']],
  ['Lakshmi Narayanan', '+919800000005', '1958-02-14', 'female', 'O-', ['Aspirin'], ['Osteoarthritis']],
  ['Karan Malhotra', '+919800000006', '2001-12-19', 'male', 'B-', [], []],
  ['Fatima Khan', '+919800000007', '1990-06-08', 'female', 'A-', [], ['PCOS']],
  ['Arjun Reddy', '+919800000008', '1969-03-27', 'male', 'O+', ['Ibuprofen'], ['Type 2 diabetes']],
  ['Pooja Singh', '+919800000009', '1999-10-11', 'female', 'B+', [], []],
  ['Thomas Mathew', '+919800000010', '1948-08-01', 'male', 'A+', [], ['COPD', 'Hypertension']],
  ['Ishita Bose', '+919800000011', '2012-05-25', 'female', 'O+', ['Peanuts'], []],
  ['Vikram Joshi', '+919800000012', '1985-02-17', 'male', 'A+', [], ['Migraine']],
  ['Anjali Deshmukh', '+919800000013', '1992-09-04', 'female', 'O+', [], ['Iron deficiency anaemia']],
  ['Ravi Shankar Prasad', '+919800000014', '1963-06-21', 'male', 'B+', ['Sulfa drugs'], ['Type 2 diabetes', 'CKD stage 2']],
  ['Nandini Hegde', '+919800000015', '1994-12-02', 'female', 'AB-', [], ['Pregnancy (24 weeks)']],
  ['Siddharth Menon', '+919800000016', '2015-03-15', 'male', 'O+', ['Dust mites'], ['Allergic rhinitis']],
  ['Kavitha Subramanian', '+919800000017', '1971-08-29', 'female', 'A+', ['Codeine'], ['Hypothyroidism', 'Osteoporosis']],
  ['Mohammed Rafiq', '+919800000018', '1955-11-11', 'male', 'B-', [], ['Coronary artery disease', 'Hypertension']],
  ['Priyanka Chatterjee', '+919800000019', '1997-01-23', 'female', 'O+', [], ['Acne vulgaris']],
  ['Harpreet Kaur', '+919800000020', '1980-05-06', 'female', 'A+', ['Penicillin'], ['Rheumatoid arthritis']],
  ['Aditya Kulkarni', '+919800000003', '2019-07-14', 'male', 'A+', [], []],
  ['Gopal Krishnan', '+919800000021', '1944-10-30', 'male', 'O+', [], ["Parkinson's disease", 'BPH']],
  ['Zara Sheikh', '+919800000022', '2009-04-18', 'female', 'B+', [], ['Type 1 diabetes']],
  ['Deepak Yadav', '+919800000023', '1990-08-08', 'male', 'O-', [], ['Low back pain']],
]

async function main() {
  console.log('Seeding MediSync database...')

  const clinicId = 'cln_sunrise'
  const now = new Date()
  const renewsAt = new Date(now.getTime() + 22 * 86_400_000)

  await prisma.clinic.upsert({
    where: { id: clinicId },
    update: {},
    create: {
      id: clinicId,
      slug: 'sunrise',
      name: 'Sunrise Family Clinic',
      phone: '+918040000000',
      email: 'hello@sunrise.example',
      address: '12, 4th Cross, Indiranagar',
      city: 'Bengaluru',
      about:
        'Family medicine and child care. Walk-ins welcome; online and video consultations available.',
      letterheadNote: 'Mon–Sat 9 AM–2 PM, 4 PM–10 PM · Sun 10 AM–2 PM',
      onboardingStep: 6,
      onboardingDone: true,
      plan: 'clinic',
      subscriptionStatus: 'active',
      renewsAt,
      doctorLimit: 5,
      reminder24h: true,
      reminder1h: true,
      followUpReminder: true,
      cancellationWindowHours: 4,
      refundPercentInsideWindow: 50,
      refundPercentOutsideWindow: 100,
      flagAiDictation: true,
      flagTvMode: true,
    },
  })

  const passwordHash = await argon2.hash(DEMO_PASSWORD)

  const usersData = [
    {
      id: 'usr_admin',
      clinicId,
      name: 'Priya Sharma',
      email: 'admin@sunrise.example',
      role: 'admin' as const,
      twoFactorEnabled: true,
      totpSecretEnc: 'JBSWY3DPEHPK3PXP',
      status: 'active' as const,
    },
    {
      id: 'usr_doctor',
      clinicId,
      name: 'Dr. Ananya Rao',
      email: 'doctor@sunrise.example',
      role: 'doctor' as const,
      twoFactorEnabled: false,
      totpSecretEnc: null,
      status: 'active' as const,
    },
    {
      id: 'usr_doctor2',
      clinicId,
      name: 'Dr. Vikram Mehta',
      email: 'mehta@sunrise.example',
      role: 'doctor' as const,
      twoFactorEnabled: true,
      totpSecretEnc: 'JBSWY3DPEHPK3PXP',
      status: 'active' as const,
    },
    {
      id: 'usr_reception',
      clinicId,
      name: 'Rahul Verma',
      email: 'reception@sunrise.example',
      role: 'receptionist' as const,
      twoFactorEnabled: false,
      totpSecretEnc: null,
      status: 'active' as const,
    },
    {
      id: 'usr_admin2',
      clinicId,
      name: 'Arvind Kumar',
      email: 'arvind.kumar@sunrise.example',
      role: 'admin' as const,
      twoFactorEnabled: true,
      totpSecretEnc: 'JBSWY3DPEHPK3PXP',
      status: 'active' as const,
    },
    {
      id: 'usr_joshi',
      clinicId,
      name: 'Dr. Neha Joshi',
      email: 'neha.joshi@sunrise.example',
      role: 'doctor' as const,
      twoFactorEnabled: true,
      totpSecretEnc: 'JBSWY3DPEHPK3PXP',
      status: 'active' as const,
    },
    {
      id: 'usr_pillai',
      clinicId,
      name: 'Dr. Suresh Pillai',
      email: 'suresh.pillai@sunrise.example',
      role: 'doctor' as const,
      twoFactorEnabled: false,
      totpSecretEnc: null,
      status: 'active' as const,
    },
    {
      id: 'usr_hegde',
      clinicId,
      name: 'Dr. Divya Hegde',
      email: 'divya.hegde@sunrise.example',
      role: 'doctor' as const,
      twoFactorEnabled: false,
      totpSecretEnc: null,
      status: 'invited' as const,
    },
    {
      id: 'usr_reception2',
      clinicId,
      name: 'Anjali Nair',
      email: 'anjali.nair@sunrise.example',
      role: 'receptionist' as const,
      twoFactorEnabled: false,
      totpSecretEnc: null,
      status: 'active' as const,
    },
    {
      id: 'usr_reception3',
      clinicId,
      name: 'Mohan Das',
      email: 'mohan.das@sunrise.example',
      role: 'receptionist' as const,
      twoFactorEnabled: false,
      totpSecretEnc: null,
      status: 'deactivated' as const,
    },
    {
      id: 'usr_super',
      clinicId: null,
      name: 'Platform Support',
      email: 'support@medisync.example',
      role: 'superadmin' as const,
      twoFactorEnabled: true,
      totpSecretEnc: 'JBSWY3DPEHPK3PXP',
      status: 'active' as const,
    },
  ]

  for (const u of usersData) {
    await prisma.user.upsert({
      where: { id: u.id },
      update: {},
      create: {
        ...u,
        passwordHash,
      },
    })
  }

  const doctorsData = [
    {
      id: 'doc_rao',
      clinicId,
      userId: 'usr_doctor',
      name: 'Dr. Ananya Rao',
      specialty: 'General Physician',
      qualification: 'MBBS, MD (Internal Medicine)',
      registrationNo: 'KMC 84512',
      council: 'Karnataka Medical Council',
      feeClinic: 50000,
      feeVideo: 40000,
      slotMinutes: 15,
      bio: '12 years in family medicine. Diabetes, hypertension, fevers and infections.',
      active: true,
      color: '#0f766e',
    },
    {
      id: 'doc_mehta',
      clinicId,
      userId: 'usr_doctor2',
      name: 'Dr. Vikram Mehta',
      specialty: 'Paediatrician',
      qualification: 'MBBS, DCH',
      registrationNo: 'KMC 90233',
      council: 'Karnataka Medical Council',
      feeClinic: 60000,
      feeVideo: 50000,
      slotMinutes: 15,
      bio: 'Child health, vaccinations and growth checks.',
      active: true,
      color: '#7c3aed',
    },
    {
      id: 'doc_joshi',
      clinicId,
      userId: 'usr_joshi',
      name: 'Dr. Neha Joshi',
      specialty: 'Gynaecologist',
      qualification: 'MBBS, MS (Obstetrics & Gynaecology)',
      registrationNo: 'KMC 77812',
      council: 'Karnataka Medical Council',
      feeClinic: 70000,
      feeVideo: 60000,
      slotMinutes: 20,
      bio: 'Pregnancy care, PCOS, menstrual problems and menopause.',
      active: true,
      color: '#db2777',
    },
    {
      id: 'doc_pillai',
      clinicId,
      userId: 'usr_pillai',
      name: 'Dr. Suresh Pillai',
      specialty: 'Orthopaedic Surgeon',
      qualification: 'MBBS, MS (Orthopaedics)',
      registrationNo: 'KMC 65120',
      council: 'Karnataka Medical Council',
      feeClinic: 80000,
      feeVideo: 60000,
      slotMinutes: 15,
      bio: 'Joint pain, back pain, sports injuries and fracture follow-ups.',
      active: true,
      color: '#b45309',
    },
    {
      id: 'doc_hegde',
      clinicId,
      userId: 'usr_hegde',
      name: 'Dr. Divya Hegde',
      specialty: 'Dermatologist',
      qualification: 'MBBS, MD (DVL)',
      registrationNo: 'KMC 98144',
      council: 'Karnataka Medical Council',
      feeClinic: 60000,
      feeVideo: 50000,
      slotMinutes: 15,
      bio: 'Acne, eczema, hair fall and skin allergies. Video follow-ups welcome.',
      active: true,
      color: '#2563eb',
    },
  ]

  for (const doc of doctorsData) {
    await prisma.doctor.upsert({
      where: { id: doc.id },
      update: {},
      create: doc,
    })

    // Seed default weekly schedule if none exists
    const existingBlocks = await prisma.scheduleBlock.count({ where: { doctorId: doc.id } })
    if (existingBlocks === 0) {
      const blocks = []
      for (let wd = 1; wd <= 6; wd++) {
        blocks.push(
          {
            doctorId: doc.id,
            weekday: wd,
            start: '09:00',
            end: '14:00',
            mode: 'both' as const,
            slotMinutes: doc.slotMinutes,
          },
          {
            doctorId: doc.id,
            weekday: wd,
            start: '16:00',
            end: '22:00',
            mode: 'both' as const,
            slotMinutes: doc.slotMinutes,
          },
        )
      }
      blocks.push(
        {
          doctorId: doc.id,
          weekday: 0,
          start: '10:00',
          end: '14:00',
          mode: 'both' as const,
          slotMinutes: doc.slotMinutes,
        },
        {
          doctorId: doc.id,
          weekday: 0,
          start: '17:00',
          end: '21:00',
          mode: 'video' as const,
          slotMinutes: doc.slotMinutes,
        },
      )
      await prisma.scheduleBlock.createMany({ data: blocks })
    }
  }

  // Seed Medicines
  const medCount = await prisma.medicine.count()
  if (medCount === 0) {
    await prisma.medicine.createMany({
      data: MEDICINES.map(([name, strength, form, favourite]) => ({
        name,
        strength,
        form,
        favourite: Boolean(favourite),
      })),
    })
  }

  // Seed 25 Patients (with encrypted allergies & conditions)
  for (let i = 0; i < PATIENTS.length; i++) {
    const [name, phone, dob, gender, bloodGroup, allergies, conditions] = PATIENTS[i]!
    const patientId = `pat_${i + 1}`
    await prisma.patient.upsert({
      where: { id: patientId },
      update: {},
      create: {
        id: patientId,
        clinicId,
        name,
        phone,
        dob,
        gender,
        bloodGroup,
        allergiesEnc: JSON.stringify(allergies),
        conditionsEnc: JSON.stringify(conditions),
      },
    })
  }

  // Seed 30 days of historical appointments & payments if none exist
  const apptCount = await prisma.appointment.count({ where: { clinicId } })
  if (apptCount === 0) {
    const docIds = ['doc_rao', 'doc_mehta', 'doc_joshi', 'doc_pillai']
    const fees = [50000, 60000, 70000, 80000]

    for (let dayOffset = 1; dayOffset <= 30; dayOffset++) {
      const docIdx = dayOffset % docIds.length
      const doctorId = docIds[docIdx]!
      const fee = fees[docIdx]!
      const patientId = `pat_${(dayOffset % PATIENTS.length) + 1}`

      const startAt = new Date(now.getTime() - dayOffset * 86_400_000)
      startAt.setUTCHours(4, 30, 0, 0) // 10:00 IST
      const endAt = new Date(startAt.getTime() + 15 * 60_000)
      const isVideo = dayOffset % 3 === 0

      const appt = await prisma.appointment.create({
        data: {
          clinicId,
          doctorId,
          patientId,
          startAt,
          endAt,
          type: isVideo ? 'video' : 'clinic',
          status: dayOffset % 7 === 0 ? 'no_show' : 'completed',
          source: dayOffset % 2 === 0 ? 'online' : 'reception',
          paymentStatus: 'paid',
          fee,
          reason: 'Routine consultation',
        },
      })

      await prisma.payment.create({
        data: {
          clinicId,
          appointmentId: appt.id,
          patientId,
          amount: fee,
          platformFeePaise: isVideo ? 2000 : 0,
          method: dayOffset % 2 === 0 ? 'upi' : 'cash',
          status: 'captured',
          refundStatus: 'none',
          refundedAmount: 0,
          receiptNo: `SUN/26-27/${String(dayOffset).padStart(6, '0')}`,
          createdAt: startAt,
        },
      })
    }
  }

  console.log('Seed completed successfully.')
}

main()
  .catch((err) => {
    console.error('Seed failed:', err)
    process.exit(1)
  })
  .finally(async () => {
    await basePrisma.$disconnect()
  })

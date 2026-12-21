# Spectre result samples

Test fixtures only; not part of the built app. All files are unmodified copies from
https://github.com/henjo/polars-psf, commit `33cfb708343892cea10a547d9376b5cadea05af6`, directory `testdata/`.

| Folder | Original source | License |
|---|---|---|
| `rc-filter/` | https://github.com/ToonBettens/psf-parser `tests/data` (Spectre 23.1) | MIT, `rc-filter/LICENSE.txt` |
| `rc-ladder/` | polars-psf `testdata/spectre25` (Spectre 25.1) | MIT, `rc-ladder/LICENSE.txt` |
| `pycircuit/` | pycircuit `pycircuit/post/cds/test` (Spectre 4.4.3); `.asc` was removed from the names in `ascii/` | BSD 3-Clause, `pycircuit/LICENSE.txt` |

`ascii/` holds the text twin of the same run and is the reference for the values. Exceptions: the
`mymonte-*` files come from different Monte Carlo runs, and `mytran` has no comparable twin (a different number of points).

## SHA-256

    d8d0798a7725cbc4510ac76f6a57a495fcc04284823bcdb662463d950987676f *./pycircuit/LICENSE.txt
    b780efdb53dfd8208f4e7850c8da579649dacd0ca8adffa5638d814360a5deed *./pycircuit/ascii/pnoise0.pnoise
    c817c6d14fb0d601c946062234ac80f00c6d417c56643cbeaf79b091710f2bc0 *./pycircuit/ascii/pss0.fd.pss
    79d193f4f379d3184eb7e431c41beb5496519135ce6928e194be32b4b06488c5 *./pycircuit/ascii/pss0.td.pss
    9bdaeeb025e19e5c13945e572d47c15894fe76bac9367ba0b38f92312001feb3 *./pycircuit/binary/pnoise0.pnoise
    0c63345080bc557a5c6413a65befe14058be33994c3fbd4c51bcc0a73855280f *./pycircuit/binary/pss0.fd.pss
    5ee7ad89205305058af61ba46958d363f4f61bc86d3eaff39d330937f9e026ee *./pycircuit/binary/pss0.td.pss
    066ca180a81d7540e468e9812eaf8de5e3e72331558811e43b3b6b612c48ca96 *./rc-filter/LICENSE.txt
    d43ac38f66044b98d225f5e06f84fb1715c8cd9801a4f5de59fc544c13dd678f *./rc-filter/ascii/myac.ac
    7bace091d2f0958401da17b9e597a5d5b215567b3d0903ebfab18daff7b3f0a5 *./rc-filter/ascii/mydc.dc
    318a376cc7294bb6315424bd82049ac4d19b9ecc63bc0e156c8c966f187e12aa *./rc-filter/ascii/mysweep-000_ac1.ac
    6d83dc88d726a8a03340704a7b81bc20759bd2ef2dac888f47bc562f58bdad40 *./rc-filter/ascii/mysweep-001_ac1.ac
    b6004c7a1852c5c86d2f05971b0909112e2fb3804cfd1d7108bed0ae5de39be0 *./rc-filter/ascii/mysweep-002_ac1.ac
    92ca12e85e717f8e41e9251e4009b95799cef4ea3457416f74cbf73195e4be16 *./rc-filter/ascii/tran1.tran.tran
    c062c1a37ecbe8cadd1a3e74c61e65bf3682a75f53ef318986b1ff3e4cfba434 *./rc-filter/binary/dc2.dc
    52bdc99c3217012a2f4d5e82f4f2c52c824d49885e5bec65925d4cbb7bd97e1f *./rc-filter/binary/logFile
    d6c9a2cb08ddbe325e0c5170d6df3f4a1c64f9ef53514d30aa211842ebe7b29c *./rc-filter/binary/myac.ac
    79a3a5853c2a33e3a1bc8d0f8b83480dfaf1993bb42d4dc80f90e255a3b4b3b3 *./rc-filter/binary/mydc.dc
    69571ece39fabff8c24edaa2310b0a8ffca284369779fb3d102a59cc6920b274 *./rc-filter/binary/myinfo_Models.info
    c8d15bccdae1dbc3571b0d09f9ec3037c381338e10b1b47d971105307d8027ab *./rc-filter/binary/myinfo_Oppoint.info
    b42f1ab6cb50d80e1560c5b0248ce445d1d86b7c9b6d991d8dd865fd24949d65 *./rc-filter/binary/myinfo_all.info
    3fe042404052a9aa652beaaa67dcc6d5f41d5dd6d43ddfd4ed967d19f8b2ab09 *./rc-filter/binary/mymonte-001_dc2.dc
    96cad203a28ce6fd7ddf7e635f63fff119d6f3704bd8fa75092333e6b0612218 *./rc-filter/binary/mymonte-001_tran1.tran.tran
    0c09130aeb6ea414612701504a5ce9c4eaf962b45f05ccdebcb27f5330bd4634 *./rc-filter/binary/mymonte-002_dc2.dc
    1f9f1ce7d742f5597bde9d9a53804ea0cae92efe7c90d5d42c826e221f143bd8 *./rc-filter/binary/mymonte-002_tran1.tran.tran
    7c0c758105c06ee3d24f8da2770dfaf27f7d0ab534dc80fcf9dcd55c61942fa5 *./rc-filter/binary/mymonte-003_dc2.dc
    de5641b28e43d45cbca46dfd9d8b66ad4040a5d5d0530e00c46a6487c4b93ab9 *./rc-filter/binary/mymonte-003_tran1.tran.tran
    5aa8ad49fd0793646ef1336e1fd863bcb1c7f8266682865fbde62ee0d3bb3450 *./rc-filter/binary/mymonte_dc2.montecarlo
    a060a30d71802d8aa20dd1db041351ee8572a5e6241206f75e92f5cfa01c1dc0 *./rc-filter/binary/mymonte_tran1.montecarlo
    3ff3ef2459a3f11f1a6f2ff48b3a8e03bfb9baeca0c27932acfbd85156c32dee *./rc-filter/binary/myop.dc
    33418941442a949a0c2b57631e52716537a52b534e9d1a49a3cf93363ba02c07 *./rc-filter/binary/mysweep-000_ac1.ac
    82e7719a7072a1296f8dfbbd5f1621a71e55a4c44d3ad6fca58fdfe5bec02413 *./rc-filter/binary/mysweep-000_dc1.dc
    c7c64676ed1f0c854fda4bd491c9834ff28ffe7a0c70e8536fea36d7e6bf599f *./rc-filter/binary/mysweep-000_mynestedsweep-000_ac2.ac
    bb94c177f4c29a37e3e21812a5154dc08f91ed250097e28ae31a9b122dc4ddec *./rc-filter/binary/mysweep-000_mynestedsweep-001_ac2.ac
    20068fe5ab7b41695d8671214f8605d1daa104b38124595a481ef86b9205c5dd *./rc-filter/binary/mysweep-000_mynestedsweep-002_ac2.ac
    dcdfbc7f6e39af086830dc4fd3d585b38e75a392d5510c045834009873de9019 *./rc-filter/binary/mysweep-000_mynestedsweep_ac2.sweep
    2bed33b3568f090c550fcd26a22a0319cd192e5434b180e5a87cd242c3c67db2 *./rc-filter/binary/mysweep-001_ac1.ac
    aef243e0823aa168e41570f5ccf0ebcb26ce13d6b37ac251a877d9d1f458370b *./rc-filter/binary/mysweep-001_dc1.dc
    d2dcabf0499179b6edce605d58a32b042e3a534b667bb41afa017e3aac293131 *./rc-filter/binary/mysweep-001_mynestedsweep-000_ac2.ac
    fa07fd73b8f09ca4f2efb60a1dbbf145448c6f58758880a11c32e03462d7b2cd *./rc-filter/binary/mysweep-001_mynestedsweep-001_ac2.ac
    49f7f063028c3c2c8f3801588b6d6809f214f1d9c60678fdc4e027e5fda39dcc *./rc-filter/binary/mysweep-001_mynestedsweep-002_ac2.ac
    401e70dae682c5a88ac3425043c19b3eea9186a294af2aeca8eeb5ba5f54a052 *./rc-filter/binary/mysweep-001_mynestedsweep_ac2.sweep
    530630fb9515fdd7509eb5622084407c490df1fb36b50ae07cf82af3e14ac569 *./rc-filter/binary/mysweep-002_ac1.ac
    bec8cd3b3c32e1408c9d0dedadd22b3b1ef0d5a9d57235674d5dd022b5e5d8bc *./rc-filter/binary/mysweep-002_dc1.dc
    b262ef5cbd7af56eb7267dacfb67591fd984cec9746f48e4dd8e8bc59fa104e2 *./rc-filter/binary/mysweep-002_mynestedsweep-000_ac2.ac
    21170a78f2ce920cf91f26c2ac2de18d1e86ffcc6f5c23dde8de5adb403d81bb *./rc-filter/binary/mysweep-002_mynestedsweep-001_ac2.ac
    2d40e8c0d313a77fa8b8cc12390f73c54393843c3adc946c3e993bfbcdbfda53 *./rc-filter/binary/mysweep-002_mynestedsweep-002_ac2.ac
    abbb2701a1dad7c5942823153b1aff3595a5dd87f2d79474abcc9e43a03cc6b5 *./rc-filter/binary/mysweep-002_mynestedsweep_ac2.sweep
    036bc871b41b443e6358d8da70eb97430c920425244aa7229d5c10cfd99e1750 *./rc-filter/binary/mysweep_ac1.sweep
    569f93c399563c07549a60fcb6f1a2b7bd89e7cc311f8ecc75152d79d2b05ab1 *./rc-filter/binary/mysweep_ac2.sweep
    0e4f2f62ad9fb9566ff1e2629efe1a8fd34dfffa3956ddecc933dd17ec22256b *./rc-filter/binary/mysweep_dc1.sweep
    d0a41e02d18df39ce0ba18d0aa1f77462fbc23141193ad5f1cc3a8a815719ffa *./rc-filter/binary/mytran.tran.tran
    0056eceac12d54e8d8f9e0cf36ae3a3c0268d24cc24c5ac14d69a3417f054608 *./rc-filter/binary/tran1.tran.tran
    664dfb34cdeb0c6bb87c0b7b8cd95412069d40391fccbb52b400bbb37b974ec8 *./rc-filter/psfxl/mytran.tran.tran
    cc187cacf46f352e72a0ea74a23411f583dcf7bd1e2932ab5f28c9f7bafa23bb *./rc-filter/psfxl/mytran.tran.tran.psfxl
    bc5191b615496e30c88246e776da226d6c04a241abb9a99dedf63f771bfe5d33 *./rc-filter/psfxl/mytran.tran.tran.sig
    ccf6234151f0d9ba79883d8a2ff4bc9594992ff1fd72d7a9955cfedc88fbe3e7 *./rc-ladder/LICENSE.txt
    ad238b485f2c60264d386535fe9ae94976cb80dca3572e35aaf916d19458d9d3 *./rc-ladder/ascii/logFile
    61d39a4bb1d3bcbe6e7e426b9a70cc7b259a2218d554f33b67e5045ffdff9bef *./rc-ladder/ascii/swp_t-001_swp_r-001_ac1.ac
    25861ace51e2d5d85decf2314f84b3a0ca4f8a37e9f197cb5e5d81c584dfdad9 *./rc-ladder/ascii/swp_t-001_swp_r-001_tran1.tran.tran
    11eacc2b53b2ef83567ed8beec4d1bbf9e3f7463e17cb209e3413c22570939cc *./rc-ladder/binary/logFile
    fbf08f680a67272ca2d11d9a5dec538725721d4ea54061112f3bc6fb5a25116a *./rc-ladder/binary/swp_t-001_swp_r-001_ac1.ac
    99d82ca7fbb58cf18ed5b6eb5354745c4f760ca8b131b96ecd92ecfb8cb81cb7 *./rc-ladder/binary/swp_t-001_swp_r-001_tran1.tran.tran

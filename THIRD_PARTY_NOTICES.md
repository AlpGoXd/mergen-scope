# Third-party notices

Mergen Scope is licensed under the Apache License, Version 2.0 (see `LICENSE`).
This file lists third-party material that is included in this repository, and
projects whose public documentation or reference readers were used to check the
file-format decoders. No third-party source code is copied into `src/`.

## Included material

### Tektronix `.wfm` sample waveforms

- Location: `tests/fixtures/tek-wfm/` (test fixtures only; not part of the built app)
- Source: https://github.com/tektronix/tm_data_types, commit `7a0bfc4d4fd23cfff0b70296431f6d2252a3dce1`
- Copyright Tektronix, Inc.
- License: Apache License, Version 2.0 (`tests/fixtures/tek-wfm/LICENSE.md`)
- Details and checksums: `tests/fixtures/tek-wfm/SOURCE.md`

### Siglent SDS `.bin` sample waveforms

- Location: `tests/fixtures/siglent-sds/` (test fixtures only; not part of the built app)
- Source: https://github.com/scottprahl/RigolWFM, commit `9e6f993103f773f81df409fc65c2cc359d7bd249` (captures from a Siglent SDS814X HD)
- Copyright (c) 2020-23, Scott Prahl
- License: BSD 3-Clause (`tests/fixtures/siglent-sds/LICENSE.txt`)
- Details and checksums: `tests/fixtures/siglent-sds/SOURCE.md`

### Cadence Spectre PSF sample results

- Location: `tests/fixtures/spectre/` (test fixtures only; not part of the built app)
- Source: https://github.com/henjo/polars-psf, commit `33cfb708343892cea10a547d9376b5cadea05af6`, directory `testdata/`
  - `rc-filter/` (Spectre 23.1, from ToonBettens/psf-parser): MIT (`tests/fixtures/spectre/rc-filter/LICENSE.txt`)
  - `rc-ladder/` (Spectre 25.1, from polars-psf): MIT (`tests/fixtures/spectre/rc-ladder/LICENSE.txt`)
  - `pycircuit/` (Spectre 4.4.3, from pycircuit): BSD 3-Clause (`tests/fixtures/spectre/pycircuit/LICENSE.txt`)
- Details and checksums: `tests/fixtures/spectre/SOURCE.md`
- Note: Cadence and Spectre are trademarks of Cadence Design Systems, Inc. Nutmeg decoding was tested only with synthetic files built in the unit tests.

## Format references (no code copied)

| Format | Reference | License of the reference |
| --- | --- | --- |
| Tektronix `.wfm` (`WFM#001`–`WFM#003`) | Tektronix, *Performance Oscilloscope Reference Waveform File Format*, 077-0220-05 | Tektronix documentation |
| Tektronix `.wfm` (expected values in tests) | `tm_data_types` 0.6.0, https://github.com/tektronix/tm_data_types | Apache-2.0 |
| Siglent SDS `.bin` (Binary Format V4.0) | Siglent, *How to Extract Data from the Binary File of Siglent Oscilloscope* (2024 revision) | Siglent documentation |
| Siglent SDS `.bin` (expected values in tests) | RigolWFM 1.6.0, https://github.com/scottprahl/RigolWFM | BSD-3-Clause |
| Cadence Spectre PSF (`psfbin`, `psfascii`, `logFile`) | Format documentation of `polars-psf`, https://github.com/henjo/polars-psf (commit `33cfb708343892cea10a547d9376b5cadea05af6`), verified against PSF ASCII twins in `tests/fixtures/spectre/` (Spectre 4.4.3, 23.1, 25.1); no code copied | MIT (documentation &amp; `rc-filter`/`rc-ladder` fixtures); BSD 3-Clause (`pycircuit` fixtures) |
| Nutmeg (`.raw` binary &amp; ASCII) | SPICE3 / Nutmeg rawfile format description (tested only with synthetic files built in tests) | Public format specification |
